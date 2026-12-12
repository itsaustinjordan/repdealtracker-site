'use strict';
const $=(q,p=document)=>p.querySelector(q), all=(q,p=document)=>[...p.querySelectorAll(q)];
const motion=matchMedia('(prefers-reduced-motion: reduce)');
const mobile=matchMedia('(max-width: 760px)');
const bar=$('.nav');

// Native document scrolling is the only input. The HTML contains each complete
// example, so short windows and reduced-motion layouts can read all five in order.
const tour=$('.tour');
const stage=$('.walkthrough');
const scenes=all('.scene',stage);
const amount=$('[data-total]');
const earned=Number(amount.textContent.replace(/[^0-9]/g,''));
let active=-1, currentFrame=0;
const clamp=n=>Math.max(0,Math.min(1,n));

function showCommission(animate){
 cancelAnimationFrame(currentFrame);
 if(!animate){amount.textContent='$'+earned;return}
 const start=performance.now();
 function count(time){
  const elapsed=clamp((time-start)/590);
  amount.textContent='$'+Math.round(earned*(1-(1-elapsed)**3));
  if(elapsed<1)currentFrame=requestAnimationFrame(count)
 }
 count(start)
}

function updateTour(){
 if(!tour.classList.contains('pinned'))return;
 const rect=tour.getBoundingClientRect();
 const travel=rect.height-stage.offsetHeight;
 if(travel<=0)return;
 const ratio=clamp(-rect.top/travel);
 const position=ratio*(scenes.length-1);
 const next=Math.round(position);
 if(active!==next){
  stage.style.setProperty('--direction',next<active?-1:1);
  scenes.forEach((scene,i)=>scene.classList.toggle('current',i===next));
  active=next;
  showCommission(active===1)
 }
 const scene=scenes[active];
 scene.style.setProperty('--drift',(position-active).toFixed(4));
 scene.style.setProperty('--progress',Math.min(1,(.5+position)/scenes.length+ratio*.10).toFixed(4));
 // Run the scanner as it comes into view. A return scroll replays the reveal.
 stage.classList.toggle('onscreen',rect.top<innerHeight*.33 && rect.bottom>0);
}

function layoutTour(){
 const canPin=!motion.matches && CSS.supports('height: 100svh') && CSS.supports('position: sticky');
 tour.classList.toggle('pinned',canPin);
 if(canPin){
  // Retain the stacked layout if the text or phone would extend beyond the screen.
  const fits=stage.offsetHeight>=(mobile.matches?650:615) && scenes.every(scene=>{
   const caption=$('.caption',scene), phone=$('.illustration',scene);
   const row=mobile.matches?caption.offsetHeight+phone.offsetHeight+20:Math.max(caption.offsetHeight,phone.offsetHeight);
   return row+bar.offsetHeight+28<=stage.offsetHeight;
  });
  tour.classList.toggle('pinned',fits)
 }
 if(!tour.classList.contains('pinned')){
  stage.classList.remove('onscreen');
  scenes.forEach(scene=>{
   scene.classList.remove('current');
   scene.style.removeProperty('--progress');
   scene.style.removeProperty('--drift')
  });
  active=-1;
  showCommission(false)
 }
 updateTour()
}

all('[data-billing]').forEach(b=>b.onclick=()=>{
 const annual=b.dataset.billing==='annual';
 all('[data-billing]').forEach(btn=>btn.setAttribute('aria-pressed',btn===b));
 $('.cost strong').textContent=annual?'$59.99':'$5.99';$('.cost span').textContent=annual?'/ year':'/ month';
 $('.billing').textContent=annual?'Save $11.89 a year compared with monthly billing.':'Or $59.99 a year with the annual plan.'
});
// Ambient scan light. One scene, drawn only while it is in view.
const canvas=$('.space canvas'),ctx=canvas.getContext('2d'),show=$('.showcase'),opening=$('.hero');
let w=0,h=0,visible=true,last=0,frame=0,scrollFrame=0;
function sizeScene(){
 const scale=Math.min(1.6,devicePixelRatio||1);w=canvas.clientWidth;h=canvas.clientHeight;
 canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);ctx.setTransform(scale,0,0,scale,0,0);
 draw(0)
}
const random=i=>Math.abs(Math.sin(i*43.25+18.77)*647.81)%1;
function draw(t){
 ctx.clearRect(0,0,w,h);
 let m=mobile.matches;
 for(let j=0;j<115;j++){
  const x=random(j)*w,y=random(j+202)*h;
  if(y<88||(!m&&x<w*.47&&y<h*.77)||(m&&y<h*.46))continue;
  const a=(.44+.23*Math.cos(t*1.2+j))*random(j+42);
  ctx.fillStyle='rgba(191,218,255,'+a+')';ctx.beginPath();ctx.arc(x,y,random(j+93)*1.6+.35,0,Math.PI*2);ctx.fill()
 }
 const ribbon=(i,bright)=>{
  let q=i/45,ripple=Math.sin(t*.58+q*2)*.034;
  let gradient=ctx.createLinearGradient(0,0,w,0);
  let alpha=bright?.65:.075+.25*Math.pow(q,3);
  gradient.addColorStop(0,'rgba(62,100,255,'+alpha*.3+')');
  gradient.addColorStop(.28,'rgba(46,92,255,'+alpha*.44+')');
  gradient.addColorStop(.54,'rgba(79,144,255,'+alpha+')');
  gradient.addColorStop(.85,'rgba(99,143,255,'+alpha+')');
  gradient.addColorStop(1,'rgba(47,92,255,'+alpha*.53+')');
  ctx.strokeStyle=gradient;ctx.lineWidth=bright?1.65:.77;
  ctx.beginPath();ctx.moveTo(-w*.04,h*(m?.63+q*.1:.83+q*.16));
  ctx.bezierCurveTo(.19*w,h*(m?.76+q*.08:.64+q*.26+ripple),w*.31,h*(m?.9-q*.1:.99-q*.05),w*.56,h*(m?.7+q*.07:.75-.048*q+ripple));
  ctx.bezierCurveTo(w*.8,h*(m?.65+q*.11:.52-q*.06),w*.96,h*(m?.55+q*.09:.4-.16*q+ripple),w*1.06,h*(m?.62+q*.08:.56-.31*q));ctx.stroke();
 };
 ctx.save();ctx.globalCompositeOperation='lighter';
 for(let i=0;i<46;i++)ribbon(i,false);
 ctx.shadowBlur=16;ctx.shadowColor='#3173ff';ribbon(45,true);
 ctx.restore()
}
function run(ms){
 frame=0;if(!visible||document.hidden||motion.matches)return;
 if(ms-last>48){draw(ms/1000);last=ms}
 frame=requestAnimationFrame(run)
}
function restart(){if(!frame)frame=requestAnimationFrame(run)}
new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;if(visible)restart()}).observe(opening);
document.addEventListener('visibilitychange',restart);
function updateScroll(){
 scrollFrame=0;
 if(!motion.matches&&visible)show.style.setProperty('--scroll',Math.min(1,scrollY/opening.offsetHeight).toFixed(3));

 updateTour()
}
function queueScroll(){if(!scrollFrame)scrollFrame=requestAnimationFrame(updateScroll)}
window.addEventListener('scroll',queueScroll,{passive:true});
window.addEventListener('pageshow',queueScroll);
function refresh(){sizeScene();layoutTour();queueScroll();restart()}
window.addEventListener('resize',refresh);
motion.onchange=refresh;
document.fonts.ready.then(layoutTour);
const reveal=new IntersectionObserver(entries=>entries.forEach(entry=>{
 if(!entry.isIntersecting)return;
 if(!motion.matches&&entry.target.animate)entry.target.animate([{opacity:.14,transform:'translateY(44px)'},{opacity:1,transform:'translateY(0)'}],{duration:630,easing:'cubic-bezier(.15,.7,.3,1)'});
 reveal.unobserve(entry.target)
}),{threshold:.08});
all('.reveal').forEach(el=>reveal.observe(el));
refresh();
