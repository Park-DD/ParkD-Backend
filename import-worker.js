const { Worker, parentPort, workerData, isMainThread } = require('node:worker_threads');

if (!isMainThread && workerData?.parkd) {
  const { input, output, profile, legacy, repeated, limits } = workerData;
  const rows = [], review = [];
  const mapping = legacy ? require('./sign-profiles/nyc.json') : profile;
  require('./stage-signs')(input,output,mapping,rows,repeated,review,limits)
    .then(report => parentPort.postMessage({report, rows, review, repeated}))
    .catch(({code,lines,message}) => parentPort.postMessage({error:{code,lines,message}}));
}

module.exports = function preview(data, timeout = 300000) {
  return new Promise((resolve,reject) => {
    const worker = new Worker(__filename, {
      workerData:{...data,parkd:true}, resourceLimits:{maxOldGenerationSizeMb:512},
      env:Object.fromEntries(Object.entries(process.env).filter(([k]) =>
        ['PARKD_AUSTIN_INVENTORY','PARKD_SEATTLE_INVENTORY'].includes(k))),
    });
    const timer = setTimeout(() => { void worker.terminate(); },timeout);
    worker.once('message', result => result.error ? reject(result.error) : resolve(result));
    worker.once('error',reject);
    worker.once('exit', () => {
      clearTimeout(timer);
      reject({code:'PREVIEW_LIMIT'});
    });
  });
};
