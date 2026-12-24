import { convertHeicToJpeg, isHeicFile } from '../lib/heic-to-jpeg';

/** Keep gallery images in formats the publication service can safely crop. */
export async function prepareProfileUpload(file: Blob): Promise<Blob> {
  const name = typeof File !== 'undefined' && file instanceof File ? file.name : '';
  const type = file.type.toLowerCase();
  if (type.startsWith('video/') && !/^video\/(mp4|quicktime)(;|$)/.test(type)) {
    throw new Error('Choose an MP4 or QuickTime video.');
  }
  if (type === 'image/jpeg' || type === 'image/png') return file;
  const heic = isHeicFile({ name, type });
  if (!heic && !type.startsWith('image/') && !/\.(webp|avif|gif|bmp)$/i.test(name)) return file;
  if (heic) {
    const jpeg = await convertHeicToJpeg({ name, type, size: file.size, blob: file });
    if (jpeg.type === 'image/jpeg') return jpeg.blob;
  }
  // Decode browser-supported formats such as WebP and AVIF into a single oriented frame.
  const message = 'This photo couldn’t be converted. Try a JPEG or PNG.';
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file);
  } catch {
    throw new Error(message);
  }
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 4096 / Math.max(image.width, image.height));
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error(message);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob?.size ? resolve(blob) : reject(new Error(message)), 'image/jpeg', 0.92)
    );
  } finally {
    image.close();
  }
}
