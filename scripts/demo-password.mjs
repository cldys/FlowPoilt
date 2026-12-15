if (
  process.env.NODE_ENV !== 'development' ||
  process.env.DB_HOST !== '127.0.0.1' ||
  process.env.DB_NAME !== 'flowpilot' ||
  !process.env.DEMO_PASSWORD
)
  throw Error('仅供本地开发环境使用')
console.log(process.env.DEMO_PASSWORD)
