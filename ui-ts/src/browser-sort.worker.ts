// Only names cross the thread boundary. File objects and their object URLs
// stay with the main window, even for very large browser folder selections.
export type BrowserOrder = { indices: Uint32Array; lower: string[] };

const compare = new Intl.Collator("zh-CN").compare;
self.onmessage = ({ data: names }: MessageEvent<string[]>) => {
  const indices = new Uint32Array(names.length);
  for (let i = 0; i < indices.length; i++) indices[i] = i;
  indices.sort((a, b) => compare(names[a], names[b]));
  const lower = Array.from(indices, i => names[i].toLowerCase());
  self.postMessage({ indices, lower } satisfies BrowserOrder, { transfer: [indices.buffer] });
};
