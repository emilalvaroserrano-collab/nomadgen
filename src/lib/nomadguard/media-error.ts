/**
 * Shared media pipeline error (dependency-free so strip-types tests can
 * load the access gate without pulling in the whole Mac client).
 */
export class MediaError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MediaError";
    this.status = status;
  }
}
