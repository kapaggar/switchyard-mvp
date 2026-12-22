// Keep the old entry point for service managers. Only the explicit Apps
// command loads the provider bootstrap. PORT and DATABASE_URL are not selectors.
await import('./start.mjs')
export {}
