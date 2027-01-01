import 'dotenv/config';
import crypto from 'node:crypto';
import pg from 'pg';

const DEFAULT = {users:[],streams:[],chats:{},gifts:[],cohostRequests:[],follows:[],likes:{},tapLikes:{},notifications:[],videos:[],dms:[],favorites:[],comments:[],shares:[],saves:[],verifyCodes:{},resetTokens:{}};
const same=(a,b)=>String(a)===String(b);
const id=()=>crypto.randomUUID();
if(!process.env.DATABASE_URL)throw Error('DATABASE_URL is missing.');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:3,connectionTimeoutMillis:10000});
pool.on('error',e=>console.error('PostgreSQL idle connection error:',e.message));
let state=structuredClone(DEFAULT);
let ready=false;
let pending=Promise.resolve();
let failed=null;
const clone=x=>structuredClone(x);
function read(){if(!ready)throw Error('Database not initialized.');if(failed)throw Error('Database persistence failed: '+failed.message);return state;}
function update(fn){
 const d=read(); const next=clone(d); const result=fn(next); state=next;
 pending=pending.then(async()=>{
   await pool.query('UPDATE hillix_state SET data=$1::jsonb WHERE id=1',[JSON.stringify(next)]);
 }).catch(err=>{failed=err;console.error('FATAL PostgreSQL persistence error:',err);});
 return result;
}
async function init(){
 await pool.query('CREATE TABLE IF NOT EXISTS hillix_state (id integer PRIMARY KEY, data jsonb NOT NULL)');
 await pool.query('INSERT INTO hillix_state(id,data) VALUES (1,$1::jsonb) ON CONFLICT(id) DO NOTHING',[JSON.stringify(DEFAULT)]);
 const {rows}=await pool.query('SELECT data FROM hillix_state WHERE id=1');
 state={...clone(DEFAULT),...rows[0].data};
 state.shares ||= []; state.saves ||= []; state.comments ||= []; state.favorites ||= [];
 state.verifyCodes ||= {}; state.resetTokens ||= {};
 ready=true;
 console.log('HILLIX LIVE PostgreSQL connected.');
}
const db={
 ready:Promise.resolve(),
 flush:async()=>{await pending;if(failed)throw failed;},
 findUserByEmail(email){return read().users.find(u=>u.email.toLowerCase()===String(email).toLowerCase());},
 findUserById(userId){return read().users.find(u=>same(u.id,userId));},
 getUsers(){return read().users;},
 addUser(user){
   return update(d=>{
     const email=String(user.email).trim().toLowerCase();
     if(d.users.some(u=>u.email===email))throw Error('Email already registered.');
     const firstName=String(user.firstName||user.first_name||email.split('@')[0]).trim().slice(0,40);
     const lastName=String(user.lastName||user.last_name||'').trim().slice(0,40);
     const age=Number(user.age||0);
     const gender=String(user.gender||'').trim().slice(0,20);
     const description=String(user.description||'').trim().slice(0,300);
     const item={
       id:id(), email, firstName, lastName, age, gender, description,
       password:user.password, role:user.role||'viewer', approved:Number(user.approved||0),
       avatar:user.avatar||'', coins:Number(user.coins??1000),
       emailVerified: Boolean(user.emailVerified)
     };
     d.users.push(item); return item;
   });
 },
 updateUser(userId,changes){return update(d=>{const u=d.users.find(u=>same(u.id,userId));if(!u)return null;for(const k of ['email','firstName','lastName','age','gender','description','password','role','approved','avatar','coins','emailVerified'])if(Object.hasOwn(changes,k))u[k]=changes[k];return u;});},
 deleteUser(userId){return update(d=>{const u=d.users.find(u=>same(u.id,userId));if(!u||u.role==='owner')return false;d.users=d.users.filter(u=>!same(u.id,userId));d.follows=d.follows.filter(f=>!same(f.follower_id,userId)&&!same(f.followee_id,userId));d.cohostRequests=d.cohostRequests.filter(r=>!same(r.user_id,userId));d.notifications=d.notifications.filter(n=>!same(n.user_id,userId)&&!same(n.from_user_id,userId));d.dms=d.dms.filter(m=>!same(m.fromId,userId)&&!same(m.toId,userId));d.favorites=(d.favorites||[]).filter(f=>!same(f.user_id,userId));d.comments=(d.comments||[]).filter(c=>!same(c.user_id,userId));d.shares=(d.shares||[]).filter(s=>!same(s.user_id,userId));d.saves=(d.saves||[]).filter(s=>!same(s.user_id,userId));d.streams.forEach(s=>{if(same(s.user_id,userId))s.is_live=0;});return true;});},
 addStream(stream){
   return update(d=>{
     if(d.streams.some(s=>s.is_live&&same(s.user_id,stream.user_id)))throw Error('Host already has an active stream.');
     const item={id:id(),...stream,is_live:1,started_at:Date.now()}; d.streams.push(item);
     const host=d.users.find(u=>same(u.id,stream.user_id));
     const hostName=(host?.firstName || host?.email?.split('@')[0] || 'FRIEND').toUpperCase();
     const followers=d.follows.filter(f=>same(f.followee_id,stream.user_id));
     for(const f of followers){
       d.notifications.push({id:id(), user_id:f.follower_id, from_user_id:stream.user_id, type:'friend_live', room:stream.room, message:`YOUR FRIEND ${hostName} IS LIVE — COME HAVE FUN WITH HER OR HIM`, read:false, time:Date.now()});
     }
     d.notifications=d.notifications.slice(-10000); return item;
   });
 },
 getLiveStreams(){return read().streams.filter(s=>s.is_live===1);},
 getAllStreams(){return read().streams;},
 findLiveByRoom(room){return read().streams.find(s=>s.room===room&&s.is_live===1);},
 stopStream(room,userId,force=false){return update(d=>{let stopped=false;for(const s of d.streams)if(s.room===room&&s.is_live===1&&(force||same(s.user_id,userId))){s.is_live=0;s.stopped_at=Date.now();stopped=true;}if(stopped)d.cohostRequests.forEach(r=>{if(r.room===room)r.status='ended';});return stopped;});},
 requestCohost(room,userId){return update(d=>{let r=d.cohostRequests.find(x=>x.room===room&&same(x.user_id,userId));if(!r){r={room,user_id:userId,status:'pending'};d.cohostRequests.push(r);}else if(!['pending','approved'].includes(r.status))r.status='pending';r.updated_at=Date.now();return r;});},
 getCohostRequest(room,userId){return read().cohostRequests.find(r=>r.room===room&&same(r.user_id,userId));},
 getCohostRequests(room){return read().cohostRequests.filter(r=>r.room===room&&r.status==='pending');},
 setCohostStatus(room,userId,status){return update(d=>{const r=d.cohostRequests.find(x=>x.room===room&&same(x.user_id,userId));if(!r)return null;r.status=status;r.updated_at=Date.now();return r;});},
 getChat(room){return read().chats[room]||[];},
 addChat(room,email,text){return update(d=>{d.chats[room]||=[];const item={id:id(),email,text,time:Date.now()};d.chats[room].push(item);d.chats[room]=d.chats[room].slice(-200);return item;});},
 getGifts(room){return read().gifts.filter(g=>g.room===room);},
 getAllGifts(){return read().gifts;},
 sendGift(senderId,hostId,gift){return update(d=>{const sender=d.users.find(u=>same(u.id,senderId)),host=d.users.find(u=>same(u.id,hostId)),price=Number(gift.price);if(!sender||!host||same(senderId,hostId))throw Error('Invalid gift recipient.');if(!Number.isSafeInteger(price)||price<=0)throw Error('Invalid gift price.');if(!Number.isSafeInteger(sender.coins)||!Number.isSafeInteger(host.coins)||sender.coins<price||!Number.isSafeInteger(host.coins+price))throw Error('Insufficient or invalid coin balance.');sender.coins-=price;host.coins+=price;const item={id:id(),time:Date.now(),...gift};d.gifts.push(item);d.gifts=d.gifts.slice(-10000);return{gift:item,coinsLeft:sender.coins};});},
 follow(followerId,followeeId){
   return update(d=>{
     if(same(followerId,followeeId))throw Error('Cannot follow yourself.');
     const follower=d.users.find(u=>same(u.id,followerId)),followee=d.users.find(u=>same(u.id,followeeId));
     if(!follower||!followee)throw Error('User not found.');
     if(!d.follows.some(f=>same(f.follower_id,followerId)&&same(f.followee_id,followeeId))){
       d.follows.push({follower_id:followerId,followee_id:followeeId,created_at:Date.now()});
       const name=(follower.firstName || follower.email.split('@')[0] || 'USER').toUpperCase();
       d.notifications.push({id:id(), user_id:followeeId, from_user_id:followerId, from_email:follower.email, type:'follow', message:`${name} STARTED FOLLOWING YOU`, read:false, time:Date.now()});
       d.notifications=d.notifications.slice(-10000);
     }
     return true;
   });
 },
 unfollow(followerId,followeeId){return update(d=>{d.follows=d.follows.filter(f=>!(same(f.follower_id,followerId)&&same(f.followee_id,followeeId)));return true;});},
 isFollowing(a,b){return read().follows.some(f=>same(f.follower_id,a)&&same(f.followee_id,b));},
 getFollowers(userId){return read().follows.filter(f=>same(f.followee_id,userId));},
 getFollowing(userId){return read().follows.filter(f=>same(f.follower_id,userId));},
 tapLike(room,userId){return update(d=>{d.tapLikes[room]||={total:0,byUser:{}};d.tapLikes[room].total++;const k=String(userId);d.tapLikes[room].byUser[k]=(d.tapLikes[room].byUser[k]||0)+1;return(d.likes[room]||[]).length+d.tapLikes[room].total;});},
 likeRoom(room,userId){return update(d=>{d.likes[room]||=[];if(!d.likes[room].some(x=>same(x,userId)))d.likes[room].push(userId);return d.likes[room].length+(d.tapLikes[room]?.total||0);});},
 unlikeRoom(room,userId){return update(d=>{d.likes[room]=(d.likes[room]||[]).filter(x=>!same(x,userId));return d.likes[room].length+(d.tapLikes[room]?.total||0);});},
 getLikeCount(room){const d=read();return(d.likes[room]||[]).length+(d.tapLikes[room]?.total||0);},
 getTapCount(room){return read().tapLikes[room]?.total||0;},
 addNotification(notification){return update(d=>{const item={id:id(),...notification,read:false,time:Date.now()};d.notifications.push(item);d.notifications=d.notifications.slice(-10000);return item;});},
 getNotifications(userId){return read().notifications.filter(n=>same(n.user_id,userId)).sort((a,b)=>b.time-a.time).slice(0,100);},
 markNotificationsRead(userId){return update(d=>{d.notifications.forEach(n=>{if(same(n.user_id,userId))n.read=true;});return true;});},
 addVideo(video){return update(d=>{const item={id:id(),...video,created_at:Date.now(),published:true,likes:0,favorites:0,shares:0,comments:0,saves:0};d.videos.push(item);return item;});},
 getVideos(category=''){return read().videos.filter(v=>v.published&&(!category||v.category===category)).sort((a,b)=>b.created_at-a.created_at);},
 getMyVideos(userId){return read().videos.filter(v=>same(v.user_id,userId)).sort((a,b)=>b.created_at-a.created_at);},
 findVideo(videoId){return read().videos.find(v=>same(v.id,videoId));},
 toggleFavorite(userId,videoId){return update(d=>{d.favorites ||= [];const idx=d.favorites.findIndex(f=>same(f.user_id,userId)&&same(f.video_id,videoId));const video=d.videos.find(v=>same(v.id,videoId));if(idx>=0){d.favorites.splice(idx,1);if(video) video.favorites=Math.max(0,Number(video.favorites||0)-1);return {favorited:false,count:video?.favorites||0};}else{d.favorites.push({user_id:String(userId),video_id:String(videoId),created_at:Date.now()});if(video) video.favorites=Number(video.favorites||0)+1;return {favorited:true,count:video?.favorites||0};}});},
 isFavorited(userId,videoId){ return (read().favorites||[]).some(f=>same(f.user_id,userId)&&same(f.video_id,videoId)); },
 toggleSave(userId,videoId){return update(d=>{d.saves ||= [];const idx=d.saves.findIndex(s=>same(s.user_id,userId)&&same(s.video_id,videoId));const video=d.videos.find(v=>same(v.id,videoId));if(idx>=0){d.saves.splice(idx,1);if(video) video.saves=Math.max(0,Number(video.saves||0)-1);return {saved:false,count:video?.saves||0};}else{d.saves.push({user_id:String(userId),video_id:String(videoId),created_at:Date.now()});if(video) video.saves=Number(video.saves||0)+1;return {saved:true,count:video?.saves||0};}});},
 isSaved(userId,videoId){ return (read().saves||[]).some(s=>same(s.user_id,userId)&&same(s.video_id,videoId)); },
 addShare(videoId,userId){return update(d=>{d.shares ||= [];const video=d.videos.find(v=>same(v.id,videoId));d.shares.push({id:id(),video_id:String(videoId),user_id:String(userId||''),time:Date.now()});if(video) video.shares=Number(video.shares||0)+1;return {count:video?.shares||0};});},
 getFavoriteCountForUser(userId){const d=read();const videos=d.videos.filter(v=>same(v.user_id,userId));const videoFavs=videos.reduce((sum,v)=>sum+Number(v.favorites||0),0);const directFavs=(d.favorites||[]).filter(f=>same(f.user_id,userId)).length;return videoFavs + directFavs;},
 getTotalLikesForUser(userId){const d=read();const videos=d.videos.filter(v=>same(v.user_id,userId));const videoLikes=videos.reduce((sum,v)=>sum+Number(v.likes||0),0);const streams=d.streams.filter(s=>same(s.user_id,userId));const streamLikes=streams.reduce((sum,s)=>sum+(d.likes[s.room]||[]).length+(d.tapLikes[s.room]?.total||0),0);return videoLikes + streamLikes;},
 addVideoComment(videoId,user,text){return update(d=>{d.comments ||= [];const item = {id: id(), video_id: String(videoId), user_id: String(user.id), email: user.email, firstName: user.firstName || user.email.split('@')[0], avatar: user.avatar || '', text: String(text).trim().slice(0, 500), time: Date.now()};d.comments.push(item);d.comments = d.comments.slice(-20000);const video=d.videos.find(v=>same(v.id,videoId));if(video) video.comments=Number(video.comments||0)+1;return item;});},
 getVideoComments(videoId){return (read().comments||[]).filter(c=>same(c.video_id,videoId)).sort((a,b)=>b.time-a.time);},
 sendDM(fromId,toId,text){return update(d=>{const from=d.users.find(u=>same(u.id,fromId)),to=d.users.find(u=>same(u.id,toId));if(!from||!to||same(fromId,toId))throw Error('Invalid recipient.');const msg={id:id(),fromId:String(fromId),toId:String(toId),text:String(text).trim().slice(0,1000),time:Date.now(),read:false};d.dms.push(msg); d.dms=d.dms.slice(-20000); return msg;});},
 getDMHistory(userA,userB){return read().dms.filter(m=>(same(m.fromId,userA)&&same(m.toId,userB))||(same(m.fromId,userB)&&same(m.toId,userA))).sort((a,b)=>a.time-b.time);},
 getInboxList(userId){const d=read(); const map=new Map();for(const m of d.dms){if(!same(m.fromId,userId)&&!same(m.toId,userId))continue;const other=String(same(m.fromId,userId)?m.toId:m.fromId);const prev=map.get(other);const unreadIncrement=(same(m.toId,userId)&&!m.read)?1:0;if(!prev||m.time>prev.lastTime){map.set(other,{otherId:other,lastText:m.text,lastTime:m.time,unread:(prev?.unread||0)+unreadIncrement});}else if(unreadIncrement){prev.unread=(prev.unread||0)+1;}}return [...map.values()].sort((a,b)=>b.lastTime-a.lastTime).map(item=>{const u=d.users.find(x=>same(x.id,item.otherId));return {...item,email:u?.email||'User',firstName:u?.firstName||'',avatar:u?.avatar||''};});},
 markDMRead(readerId,otherId){return update(d=>{ d.dms.forEach(m=>{ if(same(m.toId,readerId)&&same(m.fromId,otherId))m.read=true; }); return true; });},
 setVerifyCode(email, code){
   return update(d=>{
     d.verifyCodes ||= {};
     d.verifyCodes[String(email).toLowerCase()] = { code: String(code), expires: Date.now() + 15*60*1000 };
     return true;
   });
 },
 checkVerifyCode(email, code){
   const d=read();
   const rec=(d.verifyCodes||{})[String(email).toLowerCase()];
   if(!rec) return { ok:false, reason:'No code requested. Request a new code.' };
   if(Date.now() > rec.expires) return { ok:false, reason:'Code expired. Request a new code.' };
   if(String(rec.code) !== String(code)) return { ok:false, reason:'Incorrect verification code.' };
   return { ok:true };
 },
 clearVerifyCode(email){
   return update(d=>{ delete (d.verifyCodes||{})[String(email).toLowerCase()]; return true; });
 },
 setResetToken(email, token){
   return update(d=>{
     d.resetTokens ||= {};
     d.resetTokens[String(email).toLowerCase()] = { token:String(token), expires: Date.now() + 30*60*1000 };
     return true;
   });
 },
 checkResetToken(token){
   const d=read();
   const entries=Object.entries(d.resetTokens||{});
   for(const [email, rec] of entries){
     if(rec.token===token){
       if(Date.now() > rec.expires) return { ok:false, reason:'Reset link expired.' };
       return { ok:true, email };
     }
   }
   return { ok:false, reason:'Invalid reset link.' };
 },
 clearResetToken(email){
   return update(d=>{ delete (d.resetTokens||{})[String(email).toLowerCase()]; return true; });
 }
};
await init();
export default db;
