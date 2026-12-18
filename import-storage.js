const fs = require('node:fs');
const path = require('node:path');

// Use a dedicated per-instance directory. Only reclaim expired job folders.
function prepare(root, now = Date.now()) {
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if (fs.lstatSync(root).isSymbolicLink()) throw Error('Invalid staging root');
  for (const item of fs.readdirSync(root,{withFileTypes:true})) {
    if (!item.isDirectory() || !/^job-[a-zA-Z0-9]{6}$/.test(item.name)) continue;
    const dir = path.join(root,item.name);
    if (now - fs.lstatSync(dir).mtimeMs > 86400000)
      fs.rmSync(dir,{recursive:true,force:true});
  }
}
module.exports = { prepare };
