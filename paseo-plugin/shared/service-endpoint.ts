// URL normalizes hex, octal, abbreviated and integer IPs. Require the user to
// explicitly enter a dotted decimal address when opting into plaintext LAN HTTP.
export function serviceEndpointKind(value:string) {
  if(!value || value.length>2048 || /[\\?#\s]/.test(value))return;
  let url:URL;
  try { url=new URL(value); } catch { return; }
  if(url.username || url.password || !/^https?:\/\/[^/@]+(?:\/|$)/i.test(value))return;
  if(url.protocol==='https:')return 'https';
  const host=url.hostname;
  if(['127.0.0.1','localhost','[::1]'].includes(host))return 'loopback';
  const literal=/^http:\/\/(\d+\.\d+\.\d+\.\d+)(?::\d+)?(?:\/|$)/i.exec(value)?.[1];
  if(literal===host && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))return 'lan';
}
