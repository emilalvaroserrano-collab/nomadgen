import { Link, useRouterState } from "@tanstack/react-router";
import { Clapperboard, FolderOpen, ImageIcon, Images, Moon, Settings, SunMedium } from "lucide-react";
import { useEffect, useState } from "react";
import { useAccount } from "@/lib/nomadguard/session";

const LINKS = [
  { to: "/", label: "Create", icon: Clapperboard },
  { to: "/images", label: "Image", icon: ImageIcon },
  { to: "/projects", label: "Projects", icon: FolderOpen },
  { to: "/gallery", label: "Gallery", icon: Images },
  { to: "/settings", label: "Settings", icon: Settings },
] as const;

export function Shell({ children }: { children: React.ReactNode }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { user, signOut } = useAccount();
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const stored = localStorage.getItem("ng-theme");
    const next = stored === "dark";
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
  }, []);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("ng-theme", next ? "dark" : "light");
  }

  return (
    <div className="min-h-dvh bg-paper text-ink">
      <header className="sticky top-0 z-30 border-b border-line bg-paper/95 backdrop-blur pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center gap-2 px-4">
          <Link to="/" className="flex min-w-0 items-center gap-2">
            <img src="/favicon.svg" alt="" className="size-8 shrink-0" />
            <span className="truncate font-display text-base text-ink">NomadGuard</span>
          </Link>
          <nav className="ml-auto hidden items-center gap-0.5 md:flex">
            {LINKS.map((link) => {
              const active = link.to === "/" ? pathname === "/" : pathname.startsWith(link.to);
              const Icon = link.icon;
              return (
                <Link
                  key={link.to}
                  to={link.to}
                  className={`flex min-h-10 items-center gap-1 rounded-full px-3 text-sm ${active ? "bg-navy text-on-navy" : "text-muted hover:bg-paper-deep hover:text-ink"}`}
                >
                  <Icon className="size-4" aria-hidden />
                  {link.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-1 md:ml-1">
            <button
              type="button"
              onClick={toggleTheme}
              className="flex size-10 items-center justify-center rounded-full text-muted hover:bg-paper-deep hover:text-ink"
              aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
            >
              {dark ? <SunMedium className="size-5" /> : <Moon className="size-5" />}
            </button>
            {user ? (
              <button type="button" onClick={() => void signOut()} className="max-w-28 truncate rounded-full px-2 py-2 text-sm text-muted">
                Sign out
              </button>
            ) : (
              <Link to="/login" className="rounded-full bg-emerald px-3 py-2 text-sm text-on-navy">
                Sign in
              </Link>
            )}
          </div>
        </div>
      </header>
      <div className="pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0">{children}</div>
      <nav className="app-tabbar fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper/95 backdrop-blur md:hidden" aria-label="Primary">
        <div className="grid grid-cols-5">
          {LINKS.map((link) => {
            const active = link.to === "/" ? pathname === "/" : pathname.startsWith(link.to);
            const Icon = link.icon;
            return (
              <Link
                key={link.to}
                to={link.to}
                className={`flex min-h-14 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] leading-none ${active ? "text-emerald" : "text-muted"}`}
              >
                <Icon className="size-5" aria-hidden />
                {link.label}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
