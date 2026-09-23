declare module 'get-mp3-duration' {
  function getMP3Duration(buffer: Buffer | Uint8Array): number;
  export default getMP3Duration;
}
