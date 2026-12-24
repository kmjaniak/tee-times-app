import * as B from './bird.js';
const ss=(a,b,x)=>{x=Math.max(0,Math.min(1,(x-a)/(b-a)));return x*x*(3-2*x)},key=(ks,t)=>{for(let i=1;i<ks.length;i++)if(t<=ks[i][0])return ks[i-1][1]+(ks[i][1]-ks[i-1][1])*ss(ks[i-1][0],ks[i][0],t);return ks.at(-1)[1]};
export const A={
 bluebird:{n:66,w:320,h:280,cols:11,dist:4.75,cy:.03,pose(i){const u=i/65;
   // quick beats in, a short glide past, then beats away
   const beats=u<.42?u/.42*3.2:u<.60?3.2+(u-.42)/.18*.25:3.45+(u-.60)/.40*3.3;
   return{ph:beats,glide:ss(.36,.44,u)*(1-ss(.56,.64,u))*.85,yaw:key([[0,.85],[.5,.38],[1,-.45]],u),roll:key([[0,.1],[.45,.42],[.7,.25],[1,-.1]],u),pitch:key([[0,-.12],[.4,.0],[.62,.16],[1,.24]],u),spread:1+ss(.36,.44,u)*(1-ss(.56,.64,u))*.7}}},
 eagle:{n:75,w:440,h:330,cols:9,dist:5.6,cy:-.03,pose(i){
   if(i<35){const u=i/35;return{ph:.25*ss(.3,1,u)*0,glide:1-.25*ss(.5,1,u),yaw:key([[0,.15],[1,.62]],u),roll:key([[0,.55],[.5,.5],[1,.40]],u),pitch:key([[0,-.18],[.6,-.05],[1,.06]],u),spread:1.4-.2*u}}
   const u=(i-35)/40;return{ph:u,glide:.25+.5*(.5+.5*Math.cos(u*6.2832)),yaw:.62+.03*Math.sin(u*6.2832),roll:.40+.04*Math.sin(u*6.2832),pitch:.06+.03*Math.sin(u*6.2832),spread:1.2,bob:.05*Math.sin(u*6.2832-1.2)+.05*Math.sin(1.2)*Math.cos(u*3.14159)*0}}}};
export function run(kind,list){const a=A[kind],{r,sc,cam}=B.stage(a.w*2,a.h*2),g=B.makeBird(kind);r.toneMappingExposure=kind==='eagle'?1.55:1.15;g.rotation.order='YZX';sc.add(g);cam.position.set(0,.45,-a.dist);cam.lookAt(0,a.cy,0);
 list=list||[...Array(a.n).keys()];const cols=Math.min(a.cols,list.length),o=document.createElement('canvas');o.width=cols*a.w;o.height=Math.ceil(list.length/cols)*a.h;const c=o.getContext('2d');c.imageSmoothingQuality='high';let clip=[];
 list.forEach((i,k)=>{const q=a.pose(i);g.pose(q.ph,q);g.rotation.set(-q.roll,q.yaw,q.pitch);g.position.y=q.bob||0;r.render(sc,cam);const x=k%cols*a.w,y=Math.floor(k/cols)*a.h;c.drawImage(r.domElement,x,y,a.w,a.h);
  const d=c.getImageData(x,y,a.w,a.h).data;for(let q=0;q<a.w;q++)if(d[q*4+3]>40||d[((a.h-1)*a.w+q)*4+3]>40){clip.push(i);break}for(let q=0;q<a.h;q++)if(d[q*a.w*4+3]>40||d[(q*a.w+a.w-1)*4+3]>40){clip.push(i);break}});
 return{url:o.toDataURL('image/webp',.78),clip,cols,w:a.w,h:a.h,n:list.length}}
