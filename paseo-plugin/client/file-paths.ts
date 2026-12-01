export type FilePathTarget = { relative?: string; absolute?: string };

const isAbsolute = (path: string) => /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path);

/** Display/copy paths only; file operations still validate paths on the server. */
export function filePathTarget(path: string, directory: string): FilePathTarget {
  const windows = /^[A-Za-z]:[\\/]/.test(directory) || directory.startsWith('\\\\');
  const separator = windows && directory.includes('\\') ? '\\' : '/';
  const root = directory.replace(windows ? /[\\/]+$/ : /\/+$/, '');
  if (isAbsolute(path)) {
    const full = windows ? path.replace(/\\/g, '/') : path;
    const prefix = (windows ? root.replace(/\\/g, '/') : root) + '/';
    const inside = windows ? full.toLowerCase().startsWith(prefix.toLowerCase()) : full.startsWith(prefix);
    return { absolute: path, ...(directory && inside ? { relative: full.slice(prefix.length) || '.' } : {}) };
  }
  return {
    relative: path || '.',
    ...(isAbsolute(directory) ? { absolute: path ? (root + separator + (windows ? path.replace(/\//g, separator) : path)) : directory } : {}),
  };
}
