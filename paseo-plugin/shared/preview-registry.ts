/** Extension hints drive host registration and page resources. Standalone
 * binary files still require a matching content signature in document-media. */
const MiB = 1024 ** 2;
export const previewBytes = {
  html: 128 * MiB, resource: 64 * MiB, snapshot: 256 * MiB, htmlCache: 512 * MiB,
  sourceText: 2 * MiB, inlineImage: 32 * MiB, markdownImages: 64 * MiB,
  pdf: 256 * MiB, image: 128 * MiB, video: 512 * MiB, mediaCache: 640 * MiB,
  streamThreshold: 16 * MiB, mp4Stream: 8192 * MiB,
  chunk: 256 * 1024,
} as const;

export const imageTypes = {
  png:'image/png', apng:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', jfif:'image/jpeg',
  gif:'image/gif', webp:'image/webp', bmp:'image/bmp', ico:'image/vnd.microsoft.icon',
  svg:'image/svg+xml', avif:'image/avif', heic:'image/heic', heif:'image/heif', hif:'image/heic',
  tif:'image/tiff', tiff:'image/tiff', jxl:'image/jxl',
};
export const videoTypes = {
  mp4:'video/mp4', m4v:'video/mp4', mov:'video/quicktime', webm:'video/webm',
  mkv:'video/x-matroska', ogv:'video/ogg', avi:'video/x-msvideo',
};
export const previewPanels = [
  {kind:'html', language:'markup', id:'html-page', title:'Workbench HTML', extensions:['html','htm']},
  {kind:'markdown', language:'markdown', id:'markdown-preview', title:'Workbench Markdown', extensions:['md','markdown','mdx']},
  {kind:'pdf', id:'pdf-preview', title:'Workbench PDF', extensions:['pdf']},
  {kind:'image', id:'image-preview', title:'Workbench Image', extensions:Object.keys(imageTypes)},
  {kind:'video', id:'video-preview', title:'Workbench Video', extensions:Object.keys(videoTypes)},
] as const;
export function previewKind(path:string) {
  const name=path.replaceAll('\\','/').split('/').at(-1)!.toLowerCase();
  const suffix=name.includes('.')?name.split('.').at(-1)!:'';
  return previewPanels.find(panel=>panel.extensions.some(ext=>ext===suffix))?.kind ?? 'source';
}
