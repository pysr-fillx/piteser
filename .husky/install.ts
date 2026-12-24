// Production installs omit Husky. Only developer checkouts need Git hooks.
if (process.env.NODE_ENV !== 'production' && !process.env.CI && process.env.HUSKY !== '0') {
  const { default: install } = await import('husky')
  process.stdout.write(install())
}
