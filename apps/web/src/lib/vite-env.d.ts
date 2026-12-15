// The app's own `VITE_*` settings; Vite's are in `vite/client`.
interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  /** Development builds only (add-dev-user D5). */
  readonly VITE_DEV_USER_EMAIL?: string;
  /** Development builds only (add-dev-user D5). */
  readonly VITE_DEV_USER_PASSWORD?: string;
}
