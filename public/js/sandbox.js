// Menjalankan HTML/JS di iframe tersekat (tanpa allow-same-origin) dan menangkap log serta galat.
function bridgeSource(token, settleMs) {
  return `(function(){
  var T=${JSON.stringify(token)};
  function send(t,d){parent.postMessage({__gravis:T,t:t,d:d},'*');}
  function fmt(x){try{return typeof x==='object'?JSON.stringify(x):String(x);}catch(e){return String(x);}}
  ['log','info','warn','error'].forEach(function(k){
    var o=console[k];
    console[k]=function(){send('log',{k:k,m:[].slice.call(arguments).map(fmt).join(' ')});return o.apply(console,arguments);};
  });
  addEventListener('error',function(e){send('err',(e.message||'Galat')+' (baris '+(e.lineno||'?')+')');});
  addEventListener('unhandledrejection',function(e){send('err','Promise ditolak: '+(e.reason&&e.reason.message||e.reason));});
  addEventListener('load',function(){setTimeout(function(){
    send('done',{text:document.body?document.body.innerText.slice(0,1500):'',els:document.getElementsByTagName('*').length});
  },${settleMs});});
})();`;
}

export function runInSandbox(buildHtml, { timeout = 5000, settle = 500 } = {}) {
  const token = Math.random().toString(36).slice(2);
  const bridge = bridgeSource(token, settle);
  const html = buildHtml(bridge);
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.style.cssText = 'position:fixed;left:-9999px;width:800px;height:600px;border:0;visibility:hidden';
    const result = { logs: [], errors: [], text: '', elements: 0, timedOut: false };
    let finished = false;
    const finish = (timedOut) => {
      if (finished) return;
      finished = true;
      result.timedOut = timedOut;
      removeEventListener('message', onMsg);
      clearTimeout(timer);
      frame.remove();
      resolve(result);
    };
    const onMsg = (ev) => {
      if (ev.source !== frame.contentWindow || ev.data?.__gravis !== token) return;
      const { t, d } = ev.data;
      if (t === 'log') result.logs.push(`[${d.k}] ${d.m}`);
      else if (t === 'err') result.errors.push(d);
      else if (t === 'done') {
        result.text = d.text;
        result.elements = d.els;
        finish(false);
      }
    };
    addEventListener('message', onMsg);
    const timer = setTimeout(() => finish(true), timeout);
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}

// JS murni dijalankan di Web Worker agar perulangan tak berujung bisa dimatikan dengan terminate().
// Worker tidak punya akses ke localStorage maupun DOM halaman.
export function runCode(code, timeout = 6000) {
  const src = `const logs = [], errors = [];
const fmt = (x) => { try { return typeof x === 'object' ? JSON.stringify(x) : String(x); } catch (e) { return String(x); } };
['log', 'info', 'warn', 'error'].forEach((k) => { console[k] = (...a) => logs.push('[' + k + '] ' + a.map(fmt).join(' ')); });
self.onmessage = async () => {
  try {
    const v = await (async () => {
${String(code)}
    })();
    if (v !== undefined) logs.push('[log] hasil: ' + fmt(v));
  } catch (e) { errors.push(String((e && e.message) || e)); }
  self.postMessage({ logs, errors });
};`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  return new Promise((resolve) => {
    const worker = new Worker(url);
    const result = { logs: [], errors: [], text: '', elements: 0, timedOut: false };
    const done = () => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const timer = setTimeout(() => {
      result.timedOut = true;
      done();
    }, timeout);
    worker.onmessage = (e) => {
      result.logs = e.data.logs;
      result.errors = e.data.errors;
      done();
    };
    worker.onerror = (e) => {
      result.errors.push(e.message || 'Galat sintaks');
      done();
    };
    worker.postMessage(0);
  });
}
