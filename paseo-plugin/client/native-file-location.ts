const absolute = (value: string) => value.startsWith('/') || /^[A-Za-z]:\//.test(value);
function normalize(value: string): string {
  const parts: string[] = [];
  for (const part of value.replace(/\\/g, '/').split('/')) {
    if (part === '..') { if (parts.length) parts.pop(); }
    else if (part && part !== '.') parts.push(part);
  }
  return (value.startsWith('/') ? '/' : '') + parts.join('/');
}
/** UI matching only; the server independently authorizes every read. */
export function nativeFileRelativePath(path: string, sessionDirectory: string, directory: string): string | undefined {
  if (!path || !sessionDirectory || !directory) return;
  path = path.replace(/\\/g, '/'); sessionDirectory = sessionDirectory.replace(/\\/g, '/'); directory = directory.replace(/\\/g, '/');
  if (!absolute(directory) || !absolute(sessionDirectory)) return;
  const full = normalize(absolute(path) ? path : sessionDirectory + '/' + path), root = normalize(directory).replace(/\/$/, '');
  const windows = /^[A-Za-z]:\//.test(root), left = windows ? full.toLowerCase() : full, right = windows ? root.toLowerCase() : root;
  if (!left.startsWith(right + '/')) return;
  const relative = full.slice(root.length + 1);
  if (!relative || relative.split('/').some(part => ['.git', '.workspace', '.workspace-workbench'].includes(part.toLowerCase()) || part.toLowerCase().startsWith('.workbench-transfer-'))) return;
  return relative;
}
