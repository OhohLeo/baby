/**
 * In-memory `expo-file-system` stand-in, shared by the two on-disk photo
 * stores' suites.
 *
 * It exists because those stores are almost entirely filesystem choreography —
 * `.part` then rename, size and mtime bounds, per-device prefixes — and a stub
 * that only records calls proves none of it. This one keeps real state, so a
 * test can assert that an interrupted download left no debris, that a rename
 * actually replaced the destination, and that pruning deleted the right files.
 *
 * Shared rather than copied into each suite: two independent fakes would drift,
 * and jscpd is a commit gate here.
 *
 * Directories honour their `(parent, name)` arguments and `list()` returns only
 * their own entries, so the preview cache and the full archive occupy genuinely
 * separate directories — which is the difference the archive suite exists to
 * check.
 */

export type FakeEntry = { bytes: string; lastModified: number };

export const fsState = {
  files: new Map<string, FakeEntry>(),
  dirExists: true,
  /** Makes `Directory.create()` throw, standing in for a read-only volume. */
  failCreate: false,
  /** What `Paths.availableDiskSpace` reports. Effectively unlimited by default. */
  availableDiskSpace: Number.MAX_SAFE_INTEGER,
};

export function resetFs(): void {
  fsState.files.clear();
  fsState.dirExists = true;
  fsState.failCreate = false;
  fsState.availableDiskSpace = Number.MAX_SAFE_INTEGER;
}

/** Seed a file directly, for tests about pruning and eviction. */
export function seedFile(uri: string, bytes: string, lastModified: number): void {
  fsState.files.set(uri, { bytes, lastModified });
}

type Parent = { uri: string } | string;

function uriOf(parent: Parent): string {
  return typeof parent === 'string' ? parent : parent.uri;
}

export function createExpoFileSystemFake() {
  class FakeFile {
    uri: string;
    name: string;
    constructor(parent: Parent, name?: string) {
      this.name = name ?? '';
      this.uri = `${uriOf(parent)}/${this.name}`;
    }
    get exists(): boolean {
      return fsState.files.has(this.uri);
    }
    get size(): number {
      return fsState.files.get(this.uri)?.bytes.length ?? 0;
    }
    get lastModified(): number | null {
      return fsState.files.get(this.uri)?.lastModified ?? null;
    }
    create(): void {
      fsState.files.set(this.uri, { bytes: '', lastModified: Date.now() });
    }
    delete(): void {
      fsState.files.delete(this.uri);
    }
    moveSync(dest: FakeFile): void {
      const entry = fsState.files.get(this.uri);
      fsState.files.delete(this.uri);
      if (entry) {
        fsState.files.set(dest.uri, entry);
      }
    }
    writableStream() {
      const uri = this.uri;
      return {
        write(chunk: string) {
          const prev = fsState.files.get(uri)?.bytes ?? '';
          fsState.files.set(uri, { bytes: prev + chunk, lastModified: Date.now() });
        },
      };
    }
  }

  class FakeDirectory {
    uri: string;
    constructor(parent: Parent, name?: string) {
      this.uri = name === undefined ? uriOf(parent) : `${uriOf(parent)}/${name}`;
    }
    get exists(): boolean {
      return fsState.dirExists;
    }
    create(): void {
      if (fsState.failCreate) {
        throw new Error('read-only volume');
      }
      fsState.dirExists = true;
    }
    list(): FakeFile[] {
      const prefix = `${this.uri}/`;
      return [...fsState.files.keys()]
        .filter((uri) => uri.startsWith(prefix))
        .map((uri) => new FakeFile(this.uri, uri.slice(prefix.length)));
    }
  }

  return {
    File: FakeFile,
    Directory: FakeDirectory,
    Paths: {
      cache: { uri: 'file:///cache' },
      document: { uri: 'file:///document' },
      get availableDiskSpace() {
        return fsState.availableDiskSpace;
      },
    },
  };
}

/**
 * A fetch response whose body pipes one chunk into whatever sink it is given,
 * with `X-Photo-Size` set to `size`.
 *
 * Shared by both store suites because the header is the hinge of both: each
 * store accepts exactly one level and refuses the other, so every test about
 * acceptance is a test about this response.
 */
export function okPhotoResponse(size: string, body = 'JPEGBYTES') {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name === 'X-Photo-Size' ? size : null) },
    body: {
      pipeTo: async (sink: { write(chunk: string): void }) => {
        sink.write(body);
      },
      cancel: async () => undefined,
    },
  };
}

/** A never-aborted signal; these suites test storage, not cancellation. */
export const NEVER_ABORTED = new AbortController().signal;

/**
 * The per-case reset both photo-store suites need: a clean filesystem, a clean
 * fetch stub, and a silenced `console.warn` (these modules log every degraded
 * path by contract, and an un-silenced suite is unreadable).
 *
 * The `jest.mock('expo-file-system', …)` factory itself has to stay inline in
 * each suite — babel-plugin-jest-hoist lifts it above every import, so it
 * cannot come from here.
 */
export function resetPhotoStoreSuite(fetchMock: jest.Mock): void {
  resetFs();
  fetchMock.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
}
