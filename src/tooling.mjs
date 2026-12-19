import {LYCEUM_FILES} from './lyceum-assets.js';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
const front = /^src\/[a-z][a-z0-9-]*\.(?:js|css|svg)$/;
const packageImages=new Set(LYCEUM_FILES);
if (process.argv[2] === 'build') {
  await fs.rm(path.join(root,'dist'),{recursive:true,force:true});
  await fs.mkdir(path.join(root,'dist','src'),{recursive:true});
  await fs.copyFile(path.join(root,'index.html'),path.join(root,'dist','index.html'));
  const files=(await fs.readdir(path.join(root,'src'))).map(n=>'src/'+n).filter(n=>front.test(n));
  files.push(...LYCEUM_FILES);
  await fs.mkdir(path.join(root,'dist','src','assets','lyceum34'),{recursive:true});
  await Promise.all(files.map(n=>fs.copyFile(path.join(root,n),path.join(root,'dist',n))));
  console.log(`dist: ${files.length+1} production files`);
} else {
  const port=Number(process.env.PORT)||1420;
  http.createServer(async(req,res)=>{
    const target=(req.url||'/').split('?')[0];
    const rel=target==='/'?'index.html':target.slice(1);
    if (!['GET','HEAD'].includes(req.method) || (rel!=='index.html'&&!front.test(rel)&&!packageImages.has(rel))) {
      res.writeHead(404);res.end('Not found');return;
    }
    try{
      const data=await fs.readFile(path.join(root,rel));
      res.writeHead(200,{'Content-Type':types[path.extname(rel)],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(req.method==='HEAD'?undefined:data);
    }catch{res.writeHead(404);res.end('Not found');}
  }).listen(port,'127.0.0.1',()=>console.log(`Лицей 34 Студия · http://127.0.0.1:${port}`));
}
