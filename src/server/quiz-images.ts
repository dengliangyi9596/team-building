import { check } from './security.js';

// Only inert raster bytes are accepted. SVG/HTML and remote image URLs are not.
export function rasterMime(bytes: Buffer, declared: string) {
  const png = bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString('ascii', 12, 16) === 'IHDR';
  const jpeg = bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
    bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217;
  const webp = bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length;
  const actual = png ? 'image/png' : jpeg ? 'image/jpeg' : webp ? 'image/webp' : '';
  check(actual && actual === declared, '请上传有效的 JPG、PNG 或 WebP 图片', 400);
  return actual;
}
