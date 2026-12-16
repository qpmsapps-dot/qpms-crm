const supportedTypes = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_STANDALONE_PHOTO_BYTES = 1_000_000;
const maxSourceBytes = 40_000_000;
const maxPixels = 50_000_000;
const maxEdge = 1600;
const processingError = 'This photo could not be processed. Try another photo.';

function supportedSignature(bytes) {
 const ascii = (...positions) => String.fromCharCode(...positions.map(i => bytes[i]));
 return (bytes[0]===255 && bytes[1]===216 && bytes[2]===255)
  || (bytes[0]===137 && ascii(1,2,3)==='PNG' && bytes[4]===13 && bytes[5]===10 && bytes[6]===26 && bytes[7]===10)
  || (ascii(0,1,2,3)==='RIFF' && ascii(8,9,10,11)==='WEBP');
}

export async function compressStandalonePhoto(file) {
 if (!file?.size || (file.type && !supportedTypes.includes(file.type))) {
  throw new Error('Choose a JPEG, PNG or WebP photo.');
 }
 if (file.size > maxSourceBytes) throw new Error('This photo is too large to prepare. Try a smaller photo.');
 const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
 if (!supportedSignature(signature)) throw new Error('Choose a JPEG, PNG or WebP photo.');
 const url = URL.createObjectURL(file);
 const canvas = document.createElement('canvas');
 try {
  // The image element uses the camera orientation. Canvas outputs upright pixels
  // and removes the original EXIF/GPS metadata.
  const photo = new Image();
  photo.style.imageOrientation = 'from-image';
  await new Promise((resolve, reject) => {
   photo.onload = resolve;
   photo.onerror = reject;
   photo.src = url;
  });
  const { naturalWidth: width, naturalHeight: height } = photo;
  if (!width || !height) throw new Error(processingError);
  if (width * height > maxPixels || Math.max(width, height) > 12_000) {
   throw new Error('This photo has too many pixels to prepare. Try a smaller photo.');
  }
  const ctx = canvas.getContext('2d', {alpha:false});
  if (!ctx) throw new Error(processingError);
  const fit = Math.min(1, maxEdge / Math.max(width, height));
  for (const [scale, quality] of [[1,.86],[1,.72],[.8,.72],[.6,.66],[.45,.60]]) {
   canvas.width = Math.max(1, Math.round(width * fit * scale));
   canvas.height = Math.max(1, Math.round(height * fit * scale));
   ctx.fillStyle = '#fff';
   ctx.fillRect(0, 0, canvas.width, canvas.height);
   ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
   const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
   if (blob?.type === 'image/jpeg' && blob.size > 0 && blob.size <= MAX_STANDALONE_PHOTO_BYTES) {
    return new File([blob], ((file.name || 'ticket-photo').replace(/\.[^.]+$/, '') || 'ticket-photo') + '.jpg', {type:'image/jpeg'});
   }
  }
  throw new Error(processingError);
 } catch (error) {
  if (error instanceof Error && error.message.startsWith('This photo')) throw error;
  throw new Error(processingError);
 } finally {
  URL.revokeObjectURL(url);
  canvas.width = 0;
  canvas.height = 0;
 }
}

export function encodeStandalonePhoto(file) {
 return new Promise((resolve,reject)=>{
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error('The photo could not be read.'));
  reader.onabort = () => reject(new Error('The photo could not be read.'));
  reader.readAsDataURL(file);
 });
}
