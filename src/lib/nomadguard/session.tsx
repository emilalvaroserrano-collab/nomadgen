import { onAuthStateChanged, type User } from "firebase/auth";
import { onValue, ref } from "firebase/database";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  authErrorMessage,
  cloudWritesInFlight,
  deleteProject,
  firebaseAuth,
  firebaseDatabase,
  readIntegrations,
  saveProject,
  signInWithEmail,
  signInWithGoogle,
  signOutAccount,
  signUpWithEmail,
} from "@/lib/firebase";
import { saveCartesiaKey, saveGeminiKey, saveHiggsfieldKey, saveOllamaKey, saveXaiKey } from "@/lib/nomadguard/api";
import {
  normalizeStudioProject,
  useStudio,
  type StudioProject,
} from "@/lib/nomadguard/store";
import { ensureMediaSession } from "@/lib/nomadguard/media-session";

type AccountValue = {
  user: User | null;
  ready: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  google: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AccountContext = createContext<AccountValue | null>(null);

export function AccountProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const auth = firebaseAuth();
    if (!auth) {
      setReady(true);
      return;
    }
    return onAuthStateChanged(auth, (next) => {
      setUser(next);
      setReady(true);
      // Do not clear local projects on the initial signed-out state: browser-mode
      // projects must survive a refresh. Explicit sign-out clears them below.
    });
  }, []);

  useEffect(() => {
    if (!user) return;
    void ensureMediaSession();
    const db = firebaseDatabase();
    if (!db) return;
    let cancelled = false;
    void readIntegrations(user.uid).then((saved) => {
      if (cancelled || !saved) return;
      if (saved.xai?.apiKey) void saveXaiKey({ data: { apiKey: saved.xai.apiKey } });
      if (saved.ollama?.apiKey) void saveOllamaKey({ data: { apiKey: saved.ollama.apiKey } });
      if (saved.gemini?.apiKey) void saveGeminiKey({ data: { apiKey: saved.gemini.apiKey } });
      if (saved.higgsfield?.apiKey) void saveHiggsfieldKey({ data: { apiKey: saved.higgsfield.apiKey } });
      if (saved.cartesia?.apiKey) void saveCartesiaKey({ data: { apiKey: saved.cartesia.apiKey } });
    });
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const db = firebaseDatabase();
    if (!db) return;
    return onValue(ref(db, `users/${user.uid}/projects`), (snapshot) => {
      // Firebase records bypass the localStorage persist migrator, so repair
      // legacy/partial storyboards here too (missing characterRegistry etc).
      const rawRemote = (snapshot.val() ?? {}) as Record<string, StudioProject>;
      const remote: Record<string, StudioProject> = Object.fromEntries(
        Object.entries(rawRemote).map(([id, project]) => [
          id,
          normalizeStudioProject(project),
        ]),
      );
      if (cloudWritesInFlight() > 0) {
        useStudio.setState((state) => ({ projects: { ...remote, ...state.projects } }));
        return;
      }
      useStudio.setState({ projects: remote });
    });
  }, [user]);

  const value = useMemo<AccountValue>(
    () => ({
      user,
      ready,
      signIn: signInWithEmail,
      signUp: signUpWithEmail,
      google: signInWithGoogle,
      signOut: async () => {
        await signOutAccount();
        useStudio.setState({ projects: {} });
      },
    }),
    [ready, user],
  );

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export function useAccount() {
  const value = useContext(AccountContext);
  if (!value) throw new Error("Account provider is missing.");
  return value;
}

export async function persistProject(project: StudioProject) {
  const uid = firebaseAuth()?.currentUser?.uid;
  if (!uid) return;
  await saveProject(uid, project);
}

export async function forgetProject(id: string) {
  const uid = firebaseAuth()?.currentUser?.uid;
  if (!uid) return;
  await deleteProject(uid, id);
}

export { authErrorMessage };
