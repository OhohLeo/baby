// Smallest JPEG the decoders accept: 1×1 px, baseline. react-native-web only
// fires `onLoad` for bytes the decoder accepts, so a placeholder body would
// leave every tile stuck at its placeholder. Typechecked by the APP's tsconfig
// (no `@types/node`), hence the minimal local Buffer shape.
type NodeBufferCtor = { from(data: string, encoding: string): never };
export const TINY_JPEG = (globalThis as unknown as { Buffer: NodeBufferCtor }).Buffer.from(
  '/9j/4AAQSkZJRgABAQEAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof' +
    'Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAAB' +
    'AAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
);
