// Cross-host binary primitives.
export const need=(ok,why)=>{if(!ok)throw new Error(why);};
export const uint=(v,a,b)=>Number.isSafeInteger(v)&&!Object.is(v,-0)&&a<=v&&v<=b;
export const text=b=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);
export const utf=s=>new TextEncoder().encode(s);
export const hex=b=>Array.from(b,v=>v.toString(16).padStart(2,'0')).join('');
export const hash=async b=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',b)));
export function join(...chunks){
 const out=new Uint8Array(chunks.reduce((n,b)=>n+b.length,0));
 let pos=0;
 for(const b of chunks){out.set(b,pos);pos+=b.length;}
 return out;
}
export const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export const exact=(o,keys)=>object(o)&&Object.keys(o).length===keys.split(' ').length&&Object.keys(o).sort().join(' ')===keys;
export function canonical(v){
 if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
 if(typeof JSON.isRawJSON==='function'&&JSON.isRawJSON(v))return JSON.stringify(v);
 if(object(v))return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
 need(typeof v!=='number'||Number.isFinite(v),'finite numbers only');
 return JSON.stringify(v);
}
export function parseEdits(s){
 need(typeof s==='string'&&s.length<=270000,'edit document limit');
 const o=JSON.parse(s);
 need(/^[\x00-\x7F]*$/.test(s)&&(o?.format==='ai2d-edits/0.4'||s.length<=16384),'edit envelope');
 // Logs and patches have no real-valued fields. Reject duplicate or escaped keys.
 const count=v=>Array.isArray(v)?v.reduce((n,x)=>n+count(x),0):object(v)?Object.values(v).reduce((n,x)=>n+1+count(x),0):0;
 const unquoted=s.replace(/"(?:\\.|[^"\\])*"/g,'""');
 need(!s.includes('\\')&&count(o)===(unquoted.match(/:/g)||[]).length&&!/[.eE+-]/.test(unquoted.replace(/true|false/g,'')),'ambiguous edit document');
 return o;
}

