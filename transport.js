const cors = require('cors');

function installTransport(app, env = process.env) {
  const production = env.NODE_ENV === 'production';
  const origins = (env.PARKD_WEB_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean);
  for (const origin of origins) {
    const parsed = new URL(origin);
    if (parsed.origin !== origin || !(parsed.protocol === 'https:' || (!production && parsed.protocol === 'http:')))
      throw Error('Invalid web origin');
  }
  if (production && !origins.length) throw Error('Configure PARKD_WEB_ORIGINS');
  if (env.PARKD_TRUSTED_PROXIES) app.set('trust proxy', env.PARKD_TRUSTED_PROXIES);
  app.disable('x-powered-by');
  const localOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  const allowedOrigins = production ? origins : [...origins, localOrigin];
  app.use((req,res,next) => {
    if (production && !req.secure && !(req.method === 'GET' && req.path === '/health'))
      return res.status(403).json({error:'HTTPS required.'});
    const origin = req.get('origin');
    if (origin && !origins.includes(origin) && (production || !localOrigin.test(origin)))
      return res.status(403).json({error:'Untrusted web origin.'});
    next();
  });
  app.use(cors({origin: allowedOrigins}));
  return origins;
}

module.exports = installTransport;
