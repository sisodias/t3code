type Navigate = (url: string) => Promise<boolean>;
const handlers = new Map<string, Navigate>();

// Output links use the mounted browser's control path, which owns server-tab control grants.
export function registerOutputNavigation(key: string, navigate: Navigate) {
  handlers.set(key, navigate);
  return () => {
    if (handlers.get(key) === navigate) handlers.delete(key);
  };
}

export async function navigateOutput(key: string, url: string) {
  const navigate = handlers.get(key);
  if (!navigate || !(await navigate(url)))
    throw Error("Open the browser and take control before switching outputs.");
}
