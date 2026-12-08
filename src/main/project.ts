// Where the project lives. Fixed here; nothing the window sends can change it.
// TODO(rename): update when the repository is renamed to `file-utilities`.
// (GitHub keeps redirecting the old address, including release downloads, so
// builds that pinned it keep working.)
export const REPOSITORY = 'https://github.com/abhishekkandari25/file-ulilities';

/**
 * Add-on archives are mirrored on this project's own releases, so that the
 * address and the bytes behind it never change. `scripts/build-addon-mirror.mjs`
 * prepares them; the expected SHA-256 of each ships inside the app.
 */
export const ADDON_MIRROR = `${REPOSITORY}/releases/download`;
