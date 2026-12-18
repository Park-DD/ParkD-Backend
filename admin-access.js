// Only Clerk's verified session claims supply factor ages (minutes).
module.exports = function adminAccess(getUser) {
  return async (req,res,next) => {
    res.set('Cache-Control','no-store');
    if (!req.clerkUserId) return res.sendStatus(401);
    const user = await getUser(req.clerkUserId);
    if (user.banned || user.publicMetadata?.role !== 'admin')
      return res.status(403).json({error:'Admin access required.'});
    const ages = req.factorAges;
    if (!Array.isArray(ages) || ages.length !== 2 ||
        !ages.every(n => Number.isSafeInteger(n) && n >= 0))
      return res.status(403).json({error:'Sign in with two factors to access the admin dashboard.'});
    if (!['GET','HEAD'].includes(req.method) && ages.some(n => n >= 15))
      return res.status(403).json({error:'Sign in again with two factors before making admin changes.'});
    next();
  };
};
