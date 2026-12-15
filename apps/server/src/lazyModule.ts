export function lazyModule<M>(load: () => Promise<M>): () => Promise<M> {
  let modulePromise: Promise<M> | undefined;
  return () => (modulePromise ??= load());
}
