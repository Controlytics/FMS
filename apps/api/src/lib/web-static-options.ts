/**
 * How the API serves files: the built web app (SERVE_WEB=true, every install) and the uploaded photos. One place, so a test can register
 * exactly what app.ts registers.
 *
 * G-06 (security audit 2026-12-10): the build shipped its source maps (`*.js.map`, the original TypeScript with
 * comments) and this server handed them to anyone who asked, no sign-in needed (`/assets/<chunk>.js.map`,
 * `/sw.js.map` → 200). The build no longer makes them (`apps/web/vite.config.ts`), Setup no longer copies them
 * (`scripts/stage-runtime.ps1`), and this refuses one that is still on disk, from an older build: `allowedPath`
 * sends it to the not-found handler, which never serves the file.
 */
export function isServableWebPath(pathName: string): boolean {
  return !/\.map$/i.test(pathName);
}

/**
 * INF-08 (security audit 2026-12-10): `/uploads/` serves only the image types the upload route stores. That route
 * checks the content and names the file after it (`modules/uploads/routes.ts`: .jpg .png .gif .webp; `.jpeg` kept
 * for a file named by hand before). Anything else under uploads\ was put there by hand: before Setup locked the
 * folder every local user could write into it, and an `.html` dropped into uploads\photos was a page on the FMS
 * address, served without sign-in, where the app's own CSP lets its scripts run. Never SVG: it can carry script.
 */
export function isServableUploadPath(pathName: string): boolean {
  return /\.(jpe?g|png|gif|webp)$/i.test(pathName);
}

export function uploadsStaticOptions(root: string) {
  return {
    root,
    prefix: '/uploads/',
    decorateReply: false,
    allowedPath: (pathName: string) => isServableUploadPath(pathName),
  };
}

export function webStaticOptions(webDir: string) {
  return {
    root: webDir,
    prefix: '/',
    wildcard: false, // serve real files; unmatched paths fall to notFound
    index: ['index.html'],
    allowedPath: (pathName: string) => isServableWebPath(pathName),
  };
}
