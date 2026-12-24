import * as T from './node_modules/three/build/three.module.js';
import { RoomEnvironment } from './node_modules/three/examples/jsm/environments/RoomEnvironment.js';
const V=(x,y,z)=>new T.Vector3(x,y,z), C=(s)=>new T.Color(s), mix=(a,b,t)=>a.clone().lerp(b,Math.max(0,Math.min(1,t)));
const ss=(a,b,x)=>{x=Math.max(0,Math.min(1,(x-a)/(b-a)));return x*x*(3-2*x)}, fr=(x)=>x-Math.floor(x);
const hash=(n)=>fr(Math.sin(n*127.1+3.7)*43758.5453);
const cr=(p0,p1,p2,p3,t)=>.5*(2*p1+(p2-p0)*t+(2*p0-5*p1+4*p2-p3)*t*t+(3*p1-p0-3*p2+p3)*t*t*t);
const samp=(a,u)=>{const n=a.length-1,f=Math.min(u,.99999)*n,i=Math.floor(f),t=f-i,g=(k)=>a[Math.max(0,Math.min(n,k))];return a[0].map((_,k)=>cr(g(i-1)[k],g(i)[k],g(i+1)[k],g(i+2)[k],t))};
// A closed tube through stations [x, y, ry, rz], with rows of overlapping feather scales pressed into it.
function loft(st,nu,nv,color,sc){
  const pos=[],col=[],idx=[];
  for(let i=0;i<=nu;i++){const u=i/nu,[x,y,ry,rz]=samp(st,u);
    for(let j=0;j<nv;j++){const a=j/nv*Math.PI*2,sy=Math.sin(a),sz=Math.cos(a);let h=0,dk=0;
      if(sc){const R=sc.rows(u),r=Math.floor(R),cv=fr(j/nv*sc.around+.5*(r%2))-.5;const p=fr(R+1.1*cv*cv);const k=ss(sc.from,sc.from+.12,u);h=sc.amp*k*p*p;dk=k*ss(.72,1,p)*.3+k*.10*hash(r*31+Math.floor(j/nv*sc.around+.5*(r%2)))}
      pos.push(x,y+(Math.max(ry,.0005)+h)*sy,(Math.max(rz,.0005)+h)*sz);
      const c=color(u,x,sy,sz,a).clone().multiplyScalar(1-dk);col.push(c.r,c.g,c.b);
      if(i<nu){const j2=(j+1)%nv,a0=i*nv+j,a1=i*nv+j2;idx.push(a0,a1,a0+nv,a1,a1+nv,a0+nv)}}}
  const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setAttribute('color',new T.Float32BufferAttribute(col,3));g.setIndex(idx);g.computeVertexNormals();return g}
class Sheaf{ // many feathers in one mesh
  constructor(){this.p=[];this.t=[];this.u=[];this.i=[]}
  add(o,w,n,d,L,W,bend,top,under,k={}){const NL=12,NW=6,b=this.p.length/3,flip=k.flip;
    for(let i=0;i<=NL;i++){const l=i/NL,ww=W*Math.pow(Math.sin(Math.PI*Math.min(.5,.12+l*.9)),.7)*Math.pow(Math.max(0,1-Math.pow(l,k.point||5)),.5);
      for(let j=0;j<=NW;j++){const v=j/NW*2-1,off=v*ww+(k.curl||0)*l*l*L,y=bend*l*l*L-(k.cup||.18)*v*v*ww;
        this.p.push(o.x+w.x*off+n.x*y+d.x*l*L,o.y+w.y*off+n.y*y+d.y*l*L,o.z+w.z*off+n.z*y+d.z*l*L);
        const shaft=1-.35*Math.exp(-v*v*90)*(1-l), barb=1-.05*(j%2), edge=ss(.55,1,Math.abs(v))*.5+ss(.82,1,l)*.5;
        const ct=mix(top[0],top[1],ss(.35,1,l)*.75+edge*.25).lerp(top[2]||top[1],ss(.8,1,Math.abs(v))*(k.fringe??.5)).multiplyScalar(shaft*barb*(k.tone||1));
        const cu=mix(under[0],under[1],ss(.3,1,l)).multiplyScalar(shaft*(k.tone||1));
        this.t.push(ct.r,ct.g,ct.b);this.u.push(cu.r,cu.g,cu.b);
        if(i<NL&&j<NW){const a=b+i*(NW+1)+j,c=a+NW+1;flip?this.i.push(a,a+1,c,a+1,c+1,c):this.i.push(a,c,a+1,a+1,c,c+1)}}}}
  meshes(mat){return [[this.t,T.FrontSide],[this.u,T.BackSide]].map(([c,side])=>{const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(this.p,3));g.setAttribute('color',new T.Float32BufferAttribute(c,3));g.setIndex(this.i);g.computeVertexNormals();const m=new T.Mesh(g,mat[side===T.FrontSide?0:1]);m.castShadow=side===T.FrontSide;m.receiveShadow=true;return m})}}
const mats=(r)=>[T.FrontSide,T.BackSide].map((side)=>new T.MeshStandardMaterial({vertexColors:true,roughness:r,metalness:0,side,shadowSide:T.DoubleSide}));

export const SPEC={
bluebird:{
  body:[[.505,.105,.02,.02],[.475,.108,.075,.07],[.41,.12,.128,.115],[.32,.112,.148,.135],[.22,.075,.152,.142],[.10,.03,.178,.168],[-.05,.0,.182,.172],[-.2,.0,.152,.146],[-.34,.012,.10,.10],[-.46,.024,.056,.066],[-.56,.03,.02,.04]],
  scale:{rows:(u)=>u*30,around:22,amp:.006,from:.22},
  color(){const blue=C('#2A66BA'),deep=C('#1A4388'),rust=C('#B9541F'),white=C('#F3EEE4');return(u,x,sy,sz,a)=>{const n=.10*Math.sin(a*11+x*40)+.06*Math.sin(a*23-x*70);const top=ss(-.12,.10,sy+n*.6-(x>.3?.16:0)+(x>.44?.35:0));const low=mix(white,rust,ss(-.24,-.08,x+n*.25));return mix(low,mix(deep,blue,ss(-.1,.35,x)+n),top)}},
  beak:[[.49,.098,.036,.034],[.525,.094,.024,.022],[.56,.088,.013,.012],[.592,.08,.002,.002]],beakColor:'#2A2B30',
  eye:[.425,.135,.103,.021,'#0B0A0A'],
  S:[.17,.105,.085],seg:[.17,.24,.20],sweep:[.45,-.25,-.55],arm:.034,
  flight:{n:17,L:(s)=>.30+.10*ss(.35,.85,s)-.03*ss(.9,1,s),W:.036,beta:(s)=>.02+1.22*Math.pow(s,1.7),point:4},
  rows:[[15,.62,.034,.012,.94],[14,.40,.032,.02,.9],[13,.26,.03,.026,.86],[12,.17,.028,.031,.82]],
  top:[C('#2E6FC6'),C('#152747'),C('#4A86D0')],under:[C('#A9B3C2'),C('#4F596B')],cov:[C('#2F74CE'),C('#1D4C96'),C('#4E90DC')],covU:[C('#D9D6D0'),C('#A9AFBA')],
  tail:{n:12,L:.36,W:.036,spread:.36,x:-.42,y:.035,top:[C('#2E6FC6'),C('#152747'),C('#4A86D0')],under:[C('#A9B3C2'),C('#6A7486')],point:5},rough:.62,
  flap:{a:.95,b:.12,out:.55,lag:.8,fold:.22}},
eagle:{
  body:[[.545,.12,.03,.03],[.52,.122,.075,.066],[.46,.13,.105,.092],[.38,.115,.115,.105],[.27,.075,.14,.135],[.12,.035,.158,.162],[-.05,.012,.158,.162],[-.22,.01,.134,.138],[-.36,.01,.108,.11],[-.48,.02,.066,.08],[-.58,.025,.02,.045]],
  scale:{rows:(u)=>u*26,around:20,amp:.009,from:.12},
  color(){const br=C('#3F2C1E'),dk=C('#271A12'),w=C('#F6F3EC');return(u,x,sy,sz,a)=>{const n=.03*Math.sin(a*9)+.018*Math.sin(a*21+1);return mix(mix(dk,br,.5+.5*sy),w,Math.max(ss(.235,.285,x+n),ss(-.40,-.46,x+n)))}},
  beak:[[.525,.118,.058,.044],[.565,.122,.052,.037],[.605,.116,.042,.028],[.638,.098,.031,.019],[.655,.072,.019,.011],[.655,.044,.003,.002]],beakColor:'#EDB021',
  eye:[.492,.150,.077,.0165,'#F2C230'],
  S:[.19,.10,.10],seg:[.32,.42,.34],sweep:[.34,-.10,-.22],arm:.046,
  flight:{n:23,L:(s)=>.44+.04*ss(0,.4,s)+.08*ss(.6,.9,s)-.04*ss(.94,1,s),W:.040,beta:(s)=>.0+.25*ss(.2,.65,s)+1.05*ss(.62,1,s),point:3},
  rows:[[20,.60,.045,.014,.92],[19,.42,.044,.024,.9],[18,.29,.042,.032,.95],[17,.19,.038,.038,1]],
  top:[C('#3E2A1D'),C('#150E0A'),C('#54402F')],under:[C('#6E5A49'),C('#2E211A')],cov:[C('#4A3425'),C('#2A1D14'),C('#7C6048')],covU:[C('#4C3627'),C('#33231A')],
  tail:{n:12,L:.34,W:.055,spread:.42,x:-.44,y:.03,top:[C('#FAF8F3'),C('#E9E4DA'),C('#FFFFFF')],under:[C('#F0ECE4'),C('#DAD3C6')],point:7},rough:.72,
  flap:{a:.52,b:.16,out:.42,lag:.9,fold:.28}}};

export function makeBird(kind){
  const s=SPEC[kind],g=new T.Group(),m=mats(s.rough);
  const body=new T.Mesh(loft(s.body,260,220,s.color(),s.scale),new T.MeshStandardMaterial({vertexColors:true,roughness:s.rough}));body.castShadow=body.receiveShadow=true;g.add(body);
  const bk=C(s.beakColor),beak=new T.Mesh(loft(s.beak.slice().reverse(),40,40,(q,x,sy,sz,a,u=1-q)=>mix(bk,bk.clone().multiplyScalar(.45),kind==='eagle'?ss(.75,1,u)*.7:ss(-.02,-.1,sy)*.4)),new T.MeshStandardMaterial({vertexColors:true,roughness:.32}));beak.castShadow=true;g.add(beak);
  if(kind==='eagle'){const y=C('#D9971B');for(const z of[1,-1]){const c=new T.Mesh(new T.SphereGeometry(1,20,14),new T.MeshStandardMaterial({color:y,roughness:.45}));c.scale.set(.034,.007,.006);c.position.set(.535,.094,z*.047);c.rotation.y=z*.42;g.add(c)}}
  const[ex,ey,ez,er,ec]=s.eye;for(const z of[1,-1]){
    const e=new T.Mesh(new T.SphereGeometry(er,28,20),new T.MeshPhysicalMaterial({color:ec,roughness:.08,clearcoat:1}));e.position.set(ex,ey,z*ez);g.add(e);
    if(kind==='eagle'){const p=new T.Mesh(new T.SphereGeometry(er*.62,20,14),new T.MeshPhysicalMaterial({color:'#080605',roughness:.05,clearcoat:1}));p.position.set(ex+er*.18,ey,z*(ez+er*.52));g.add(p);
      const b=new T.Mesh(new T.SphereGeometry(1,24,16),new T.MeshStandardMaterial({color:'#EFEBE2',roughness:.8}));b.scale.set(.046,.010,.020);b.position.set(ex+.004,ey+er*.92,z*(ez-.001));b.rotation.set(0,z*.3,-.22);b.castShadow=true;g.add(b)}
    else{const r=new T.Mesh(new T.TorusGeometry(er*1.02,er*.16,10,28),new T.MeshStandardMaterial({color:'#DDE8F4',roughness:.8}));r.position.set(ex,ey,z*(ez+er*.10));g.add(r)}}
  let dyn=[];
  // ph: where in the flap (0..1). glide 0..1 holds the wings out. spread: tail fan.
  g.pose=(ph,{glide=0,spread=1}={})=>{
    dyn.forEach(x=>{g.remove(x);x.geometry.dispose()});dyn=[];
    const f=s.flap,w=ph*Math.PI*2,k=1-glide,shf=new Sheaf(),down=-Math.sin(w); // down>0 on the downstroke
    const th=[f.b+f.a*.75*Math.cos(w)*k,f.b*.6+f.a*Math.cos(w-.25)*k,f.b*.2+(f.a+f.out*.4)*Math.cos(w-f.lag)*k+(glide*.22)];
    const fold=f.fold*Math.max(0,-down)*k; // the hand draws in on the way up
    const pitch=-.22*down*k+.04;
    for(const z of[1,-1]){
      const sw=[s.sweep[0]+fold*.35,s.sweep[1]-fold*.3,s.sweep[2]-fold*.9],P=[s.S.slice()],D=[];
      for(let q=0;q<3;q++){const d=[Math.sin(sw[q])*Math.cos(th[q]),Math.sin(th[q]),Math.cos(sw[q])*Math.cos(th[q])];D.push(d);const p=P[q],L=s.seg[q];P.push([p[0]+d[0]*L,p[1]+d[1]*L,p[2]+d[2]*L])}
      const at=(t)=>{const p=samp(P,t);const e=.01,a=samp(P,Math.max(0,t-e)),b=samp(P,Math.min(1,t+e));const span=V(0,b[1]-a[1],b[2]-a[2]).normalize();
        const tw=pitch*(.3+t),back=V(-Math.cos(tw),0,0).addScaledVector(V(0,-span.z,span.y),-Math.sin(tw)).normalize();const n=new T.Vector3().crossVectors(back,span);if(n.dot(V(0,span.z,-span.y))<0)n.negate();return{p:V(...p),span,back,n}};
      const mir=(v)=>V(v.x,v.y,v.z*z);
      const put=(t,L,W,beta,lift,bend,top,under,o={})=>{const a=at(t),d=a.back.clone().multiplyScalar(Math.cos(beta)).addScaledVector(a.span,Math.sin(beta)).addScaledVector(a.n,o.tilt||0).normalize();const wv=new T.Vector3().crossVectors(a.n,d).normalize();const o0=a.p.clone().addScaledVector(a.n,lift).addScaledVector(a.back,o.set||0);
        shf.add(mir(o0),mir(wv),mir(a.n),mir(d),L,W,bend,top,under,{...o,flip:z<0})};
      const F=s.flight,bend=(t)=>(.05+.30*down*k)*ss(.3,1,t)+glide*.10*ss(.5,1,t)-.06;
      for(let i=0;i<F.n;i++){const t=i/(F.n-1),tt=.02+.98*Math.pow(t,.9);put(tt,F.L(tt),F.W*(1-.12*ss(.7,1,tt)),F.beta(tt),-.006+.004*(1-t),bend(tt),s.top,s.under,{point:F.point,fringe:.35,tone:.93+.14*hash(i)})}
      s.rows.forEach(([n,len,W,lift,tone],r)=>{for(let i=0;i<n;i++){const t=(i+.5*(r%2)*.9)/(n-.4),tt=.01+.95*t;const L=F.L(tt)*len*(1-.12*ss(.7,1,tt));
        put(tt,L,W*(1-.25*tt),F.beta(tt)*.82,lift*(1-.6*tt),-.10,s.cov,s.covU,{point:3.2,fringe:.45,tone:tone*(.93+.14*hash(i+r*50)),cup:.3,set:-.012*r});
        if(r>0&&r<3)put(tt,L*.95,W*(1-.25*tt),F.beta(tt)*.82,-(lift*.7)*(1-.6*tt),.02,s.cov,s.covU,{point:3.2,cup:-.2,tone:.95+.1*hash(i+r*9),set:-.012*r})}});
      const arm=[];for(let q=0;q<=8;q++){const t=q/8,p=samp(P,t);arm.push([p[0],p[1],p[2],s.arm*(1-.8*t)])}
      const ag=new T.BufferGeometry(),ap=[],ac=[],ai=[],N=14,M=40;for(let i=0;i<=M;i++){const[a,b,c,r]=samp(arm,i/M);for(let j=0;j<N;j++){const an=j/N*6.2832;ap.push(a+r*Math.cos(an)*1.1,b+r*.8*Math.sin(an),(c)*z);const cc=mix(s.covU[0],s.cov[0],ss(-.3,.2,Math.sin(an)));ac.push(cc.r,cc.g,cc.b);if(i<M){const j2=(j+1)%N,q=i*N+j,q2=i*N+j2;ai.push(q,q+N,q2,q2,q+N,q2+N)}}}
      ag.setAttribute('position',new T.Float32BufferAttribute(ap,3));ag.setAttribute('color',new T.Float32BufferAttribute(ac,3));ag.setIndex(ai);ag.computeVertexNormals();
      const am=new T.Mesh(ag,new T.MeshStandardMaterial({vertexColors:true,roughness:s.rough,side:T.DoubleSide}));am.castShadow=true;dyn.push(am)}
    const tl=s.tail;for(let i=0;i<tl.n;i++){const q=i/(tl.n-1)*2-1,a=q*tl.spread*spread,dip=.10*down*k;
      const d=V(-Math.cos(a),dip-.02,Math.sin(a)).normalize(),n=V(0,1,-q*.12).normalize(),wv=new T.Vector3().crossVectors(n,d).normalize();
      shf.add(V(tl.x,tl.y+.010*(1-Math.abs(q)),q*.045),wv,n,d,tl.L*(1-.06*q*q),tl.W,-.03,tl.top,tl.under,{point:tl.point,flip:false,fringe:.3,tone:.95+.08*hash(i+7)})}
    dyn.push(...shf.meshes(m));g.add(...dyn)};
  return g}

export function stage(w,h){const r=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});r.setSize(w,h);r.setClearColor(0,0);r.shadowMap.enabled=true;r.shadowMap.type=T.PCFShadowMap;r.toneMapping=T.ACESFilmicToneMapping;r.toneMappingExposure=1.12;
  const sc=new T.Scene(),pm=new T.PMREMGenerator(r);sc.environment=pm.fromScene(new RoomEnvironment(),.04).texture;sc.environmentIntensity=.55;
  const key=new T.DirectionalLight('#FFF1D8',3.4);key.position.set(1.2,3.0,-2.6);key.castShadow=true;key.shadow.mapSize.set(2048,2048);Object.assign(key.shadow.camera,{left:-1.6,right:1.6,top:1.6,bottom:-1.6,near:.1,far:9});key.shadow.bias=-.0006;key.shadow.normalBias=.008;key.shadow.radius=4;sc.add(key);
  const rim=new T.DirectionalLight('#BFD9FF',1.6);rim.position.set(-2.2,1.6,2.6);sc.add(rim);
  const cam=new T.PerspectiveCamera(24,w/h,.1,50);document.body.append(r.domElement);return{r,sc,cam}}
export{T};
