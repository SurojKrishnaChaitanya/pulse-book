const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function assertLocalMongoUri(uri: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('Invalid MONGODB_URI format.');
  }

  // Handle comma-separated seed hosts in mongodb:// URIs.
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//, '');
  if (uri.startsWith('mongodb+srv://')) {
    throw new Error(
      'Refusing to run load/benchmark script against a mongodb+srv:// (non-local) URI.',
    );
  }
  const authorityPart = withoutScheme.split('/')[0] ?? '';
  const hostsPart = authorityPart.includes('@')
    ? (authorityPart.split('@').pop() ?? '')
    : authorityPart;
  const hostEntries = hostsPart.split(',').filter((h) => h.length > 0);

  if (hostEntries.length === 0) {
    throw new Error('MONGODB_URI must contain a local host.');
  }

  for (const entry of hostEntries) {
    let host: string;
    if (entry.startsWith('[')) {
      host = entry.slice(0, entry.indexOf(']') + 1).toLowerCase();
    } else {
      host = (entry.split(':')[0] ?? '').toLowerCase();
    }
    if (!LOCAL_HOSTS.has(host)) {
      throw new Error(
        `Refusing to run load/benchmark script against non-local host "${host}". Only localhost/127.0.0.1/::1 allowed.`,
      );
    }
  }

  return parsed;
}

export function buildIsolatedLocalMongoUri(baseUri: string, dbName: string): string {
  const parsed = assertLocalMongoUri(baseUri);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}
