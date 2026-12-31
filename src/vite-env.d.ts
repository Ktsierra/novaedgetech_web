/* eslint-disable spaced-comment */
/// <reference types="vite/client" />

/** a packed model (src/journey/models.ts reads them), imported by address */
declare module '*.glbz?url' {
  const url: string;
  export default url;
}
