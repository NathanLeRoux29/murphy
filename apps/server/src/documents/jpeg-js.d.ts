// The JPEG encoder of jpeg-js alone, without its decoder: the extraction process only writes the
// pictures of pages (pageImages.ts). RGBA pixels in, a JPEG out.
declare module 'jpeg-js/lib/encoder.js' {
  export default function encode(
    image: { width: number; height: number; data: Uint8Array },
    quality?: number,
  ): { width: number; height: number; data: Uint8Array };
}
