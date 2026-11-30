const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const crypto = require('crypto');

require('dotenv').config();

const app = express();

// Allow local dev + same-origin.
app.use(cors({
  origin: true,
  credentials: true
}));

app.use(express.json({ limit: '256kb' }));
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const DEFAULT_MEDICINES = [
  { name:'Amoxicillin', price:0, requiresPrescription:true }, { name:'ORS', price:0, requiresPrescription:false },
  { name:'Antimalarial medicine', price:0, requiresPrescription:true }, { name:'Paracetamol', price:0, requiresPrescription:false },
  { name:'Ibuprofen', price:0, requiresPrescription:false }, { name:'Aspirin', price:0, requiresPrescription:false },
  { name:'Antacid tablets', price:0, requiresPrescription:false }, { name:'Cetirizine', price:0, requiresPrescription:false },
  { name:'Cough lozenges', price:0, requiresPrescription:false }, { name:'Condoms', price:0, requiresPrescription:false },
  { name:'Emergency contraceptive pills', price:0, requiresPrescription:false }, { name:'Daily contraceptive pills', price:0, requiresPrescription:false },
  { name:'Folic acid', price:0, requiresPrescription:false }, { name:'Metformin', price:0, requiresPrescription:true },
  { name:'Amlodipine', price:0, requiresPrescription:true }, { name:'Inhaler (salbutamol)', price:0, requiresPrescription:true },
  { name:'Antibiotic eye drops', price:0, requiresPrescription:true }, { name:'Prescription skin cream', price:0, requiresPrescription:true }
];
const chatSendWindows = new Map();
const KIGALI = require('./data/kigali-addresses.json');
const USERNAME_WORDS = ['Bright','Kind','Calm','Brave','Clever','Gentle','Happy','Merry','Quiet','Sunny','Wise','Bold','Fresh','Lucky','Noble','Swift','Warm','Young','Able','Blue','Green','Silver','Golden','River','Mountain','Star','Moon','Cloud','Forest','Ocean'];
async function ensurePublicUsername(user) { const db=firebaseAdmin.firestore(),ref=db.collection('users').doc(user.uid); return db.runTransaction(async tx=>{const snap=await tx.get(ref),data=snap.data()||{};if(snap.exists&&data.usernameGenerated&&data.username)return data.username;let username;for(let i=0;i<30;i++){username=`${USERNAME_WORDS[crypto.randomInt(USERNAME_WORDS.length)]}${USERNAME_WORDS[crypto.randomInt(USERNAME_WORDS.length)]}${crypto.randomInt(10,1000)}`;const idx=db.collection('usernameIndex').doc(username.toLowerCase());const taken=await tx.get(idx);if(!taken.exists){tx.set(idx,{uid:user.uid});break}username=null}if(!username)throw new Error('Could not allocate a username. Please try again.');tx.set(ref,{uid:user.uid,email:user.email||'',username,usernameGenerated:true,createdAt:data.createdAt||firebaseAdmin.firestore.FieldValue.serverTimestamp()},{merge:true});return username;}); }
async function userIsChatMember(db,chatId,uid){const ref=db.collection('chats').doc(chatId),snap=await ref.get();return snap.exists?(Array.isArray(snap.data().members)&&snap.data().members.includes(uid))||chatId.split('_').includes(uid):chatId.split('_').includes(uid);}
async function userCanUseGroup(db,groupId,uid){const snap=await db.collection('groups').doc(groupId).get();return snap.exists&&(!snap.data().custom||snap.data().members?.includes(uid));}
function validDeliveryAddress(a) { const cells=KIGALI[a?.district]?.[a?.sector]; return !!(cells && cells.includes(a?.cell) && String(a?.streetNumber||'').trim() && String(a?.houseNumber||'').trim()); }
app.get('/api/pharmacy/medicines', async (_req, res) => {
  try { await ensureFirebaseAdminInit(); const snap = await firebaseAdmin.firestore().collection('medicines').get(); const saved = snap.docs.map(d => ({ id:d.id, ...d.data() })); const medicines = saved.length ? [...DEFAULT_MEDICINES.map(base=>saved.find(m=>m.name===base.name)||base), ...saved.filter(m=>!DEFAULT_MEDICINES.some(base=>base.name===m.name))].filter(m=>m.active!==false) : DEFAULT_MEDICINES; return res.json({ medicines }); }
  catch (e) { console.warn('Medicine catalog is using its built-in list:',e.message); return res.json({ medicines:DEFAULT_MEDICINES }); }
});

// Pharmacy order submission and review. Screenshots are uploaded directly to
// Cloudinary with a short-lived signature; only the resulting secure URL is
// stored in Firestore.
app.post('/api/pharmacy/upload-signature', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyFirebaseUser(req);
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) return res.status(503).json({ error: 'Image upload is not configured.' });
    const timestamp = Number(req.body?.timestamp);
    if (!Number.isInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return res.status(400).json({ error: 'Invalid upload timestamp.' });
    const folder = req.body?.uploadType === 'payment' ? 'urungano/pharmacy-payments' : 'urungano/pharmacy-orders';
    const params = `folder=${folder}&timestamp=${timestamp}`;
    const signature = crypto.createHash('sha1').update(params + apiSecret).digest('hex');
    return res.json({ cloudName, apiKey, timestamp, signature, folder });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to prepare upload.' }); }
});

app.post('/api/pharmacy/orders', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const deliveryAddress = { district:sanitizeString(req.body?.deliveryAddress?.district,80), sector:sanitizeString(req.body?.deliveryAddress?.sector,80), cell:sanitizeString(req.body?.deliveryAddress?.cell,80), streetNumber:sanitizeString(req.body?.deliveryAddress?.streetNumber,80), houseNumber:sanitizeString(req.body?.deliveryAddress?.houseNumber,80) };
    if (!validDeliveryAddress(deliveryAddress)) return res.status(400).json({ error:'Choose a valid Kigali district, sector, and cell, and enter street and house numbers.' });
    const lines = Array.isArray(req.body?.items) ? req.body.items : [{ drug:req.body?.drug, quantity:req.body?.quantity }];
    if (!lines.length || lines.length > 30) return res.status(400).json({ error:'Add between 1 and 30 medicines.' });
    const db = firebaseAdmin.firestore(); const catalogSnap = await db.collection('medicines').get();
    const catalog = catalogSnap.empty ? DEFAULT_MEDICINES : [...DEFAULT_MEDICINES.map(base=>catalogSnap.docs.map(d=>({id:d.id,...d.data()})).find(m=>m.name===base.name)||base), ...catalogSnap.docs.map(d=>({id:d.id,...d.data()})).filter(m=>!DEFAULT_MEDICINES.some(base=>base.name===m.name))].filter(m=>m.active!==false);
    const items = lines.map(line => { const medicine = catalog.find(m => m.name === sanitizeString(line.drug,120)); const quantity = Number(line.quantity); if (!medicine || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw Object.assign(new Error('Choose medicines from the catalog and valid quantities.'), { status:400 }); if(!(Number(medicine.price)>0)) throw Object.assign(new Error(`Set a price for ${medicine.name} before ordering.`),{status:400}); return { drug:medicine.name, quantity, unitPrice:Number(medicine.price), requiresPrescription:!!medicine.requiresPrescription }; });
    const requiresPrescription = items.some(item => item.requiresPrescription);
    const imageUrl = sanitizeString(req.body?.imageUrl, 1000);
    if (requiresPrescription && !/^https:\/\/res\.cloudinary\.com\//.test(imageUrl)) return res.status(400).json({ error: 'Upload a valid prescription image for this medicine.' });
    if (!requiresPrescription && imageUrl && !/^https:\/\/res\.cloudinary\.com\//.test(imageUrl)) return res.status(400).json({ error: 'Invalid uploaded image.' });
    const total = items.reduce((sum,item) => sum + item.unitPrice * item.quantity, 0);
    const momoCode = `*182*8*1*34345*${total}#`;
    const ref = await db.collection('pharmacyOrders').add({ userId:user.uid, deliveryAddress, items, drug:items.map(i=>i.drug).join(', '), quantity:items.reduce((sum,i)=>sum+i.quantity,0), total, requiresPrescription, ...(imageUrl ? { imageUrl } : {}), status:requiresPrescription?'pending':'approved', ...(!requiresPrescription?{momoCode}:{}), createdAt:firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true, id: ref.id });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to create order.' }); }
});

app.get('/api/pharmacy/orders', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const snap = await firebaseAdmin.firestore().collection('pharmacyOrders').where('userId', '==', user.uid).get();
    const orders = snap.docs.map(doc => ({ id: doc.id, ...doc.data() })).sort((a, b) => {
      const aTime = a.createdAt?._seconds || a.createdAt?.seconds || 0;
      const bTime = b.createdAt?._seconds || b.createdAt?.seconds || 0;
      return bTime - aTime;
    });
    return res.json({ orders });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to load your orders.' }); }
});

app.post('/api/pharmacy/orders/:id/paid', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const ref = firebaseAdmin.firestore().collection('pharmacyOrders').doc(sanitizeString(req.params.id, 150));
    const snap = await ref.get();
    if (!snap.exists || snap.data().userId !== user.uid) return res.status(404).json({ error: 'Order not found.' });
    if (snap.data().status !== 'approved') return res.status(409).json({ error: 'This order is not awaiting payment.' });
    const paymentImageUrl = sanitizeString(req.body?.paymentImageUrl, 1000);
    const paymentPhone = sanitizeString(req.body?.paymentPhone, 30);
    const phoneDigits = paymentPhone.replace(/\D/g, '');
    if (!/^[+\d\s().-]+$/.test(paymentPhone) || phoneDigits.length < 9 || phoneDigits.length > 12) return res.status(400).json({ error: 'Enter the phone number you used to make the payment.' });
    if (!/^https:\/\/res\.cloudinary\.com\//.test(paymentImageUrl)) return res.status(400).json({ error: 'Upload a valid payment screenshot before submitting.' });
    await ref.update({ status: 'payment_review', paymentImageUrl, paymentPhone, paymentSubmittedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to update payment status.' }); }
});

app.post('/api/pharmacy/orders/:id/payment-phone', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const ref = firebaseAdmin.firestore().collection('pharmacyOrders').doc(sanitizeString(req.params.id, 150));
    const snap = await ref.get();
    if (!snap.exists || snap.data().userId !== user.uid) return res.status(404).json({ error: 'Order not found.' });
    if (snap.data().status !== 'payment_review') return res.status(409).json({ error: 'This order is not awaiting payment verification.' });
    const paymentPhone = sanitizeString(req.body?.paymentPhone, 30);
    const phoneDigits = paymentPhone.replace(/\D/g, '');
    if (!/^[+\d\s().-]+$/.test(paymentPhone) || phoneDigits.length < 9 || phoneDigits.length > 12) return res.status(400).json({ error: 'Enter the phone number you used to make the payment.' });
    await ref.update({ paymentPhone, paymentPhoneUpdatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to save the payer phone number.' }); }
});

app.get('/api/account/export',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),db=firebaseAdmin.firestore();const profile=await db.collection('users').doc(user.uid).get();const orders=await db.collection('pharmacyOrders').where('userId','==',user.uid).get();const chats=await db.collection('chats').get();const conversations=[];for(const c of chats.docs){if(c.id.includes(user.uid)){const msgs=await c.ref.collection('messages').get();conversations.push({type:'private',chatId:c.id,messages:msgs.docs.map(m=>({id:m.id,...m.data()}))})}}const groups=await db.collection('groups').get();for(const g of groups.docs){const msgs=await g.ref.collection('messages').where('senderId','==',user.uid).get();if(!msgs.empty)conversations.push({type:'group-messages-sent',groupId:g.id,messages:msgs.docs.map(m=>({id:m.id,...m.data()}))})}return res.json({exportedAt:new Date().toISOString(),profile:profile.exists?profile.data():null,pharmacyOrders:orders.docs.map(d=>({id:d.id,...d.data()})),conversations});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to export account data.'});}});
app.delete('/api/account',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),db=firebaseAdmin.firestore();const orderSnap=await db.collection('pharmacyOrders').where('userId','==',user.uid).get();for(const d of orderSnap.docs)await d.ref.delete();const chats=await db.collection('chats').get();for(const c of chats.docs)if(c.id.includes(user.uid))await db.recursiveDelete(c.ref);const groups=await db.collection('groups').get();for(const g of groups.docs){const msgs=await g.ref.collection('messages').where('senderId','==',user.uid).get();for(const m of msgs.docs)await m.ref.delete()}const reports=await db.collection('chatReports').where('reporterId','==',user.uid).get();for(const r of reports.docs)await r.ref.delete();const targetReports=await db.collection('chatReports').where('targetId','==',user.uid).get();for(const r of targetReports.docs)await r.ref.set({targetId:'deleted-user'},{merge:true});await db.recursiveDelete(db.collection('users').doc(user.uid));await firebaseAdmin.auth().deleteUser(user.uid);return res.json({ok:true});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to delete account data.'});}});
app.post('/api/admin/pharmacy-orders/:id/status', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const allowed = ['approved', 'paid', 'rejected', 'delivered'];
    const status = sanitizeString(req.body?.status, 20);
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid order status.' });
    const ref = firebaseAdmin.firestore().collection('pharmacyOrders').doc(sanitizeString(req.params.id, 150));
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Order not found.' });
    if (status === 'paid' && snap.data().status !== 'payment_review') return res.status(409).json({ error: 'This order has no payment screenshot awaiting verification.' });
    if (status === 'delivered' && snap.data().status !== 'paid') return res.status(409).json({ error: 'Only verified, not-yet-delivered orders can be confirmed.' });
    const updates = { status, updatedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() };
    if (status === 'approved') updates.momoCode = `*182*8*1*34345*${Number(snap.data().total)||0}#`;
    await ref.update(updates);
    return res.json({ ok: true });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to update order.' }); }
});

app.get('/api/pharmacy/address-options', (_req,res)=>res.json({ districts:Object.keys(KIGALI), geography:KIGALI }));

app.get('/api/chat/groups', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user=await verifyFirebaseUser(req),snap=await firebaseAdmin.firestore().collection('groups').get();
    const groups=snap.docs.map(doc=>({ ...doc.data(),id:doc.id })).filter(g=>!g.custom||g.members?.includes(user.uid));
    const invitations=snap.docs.map(doc=>({ ...doc.data(),id:doc.id })).filter(g=>g.custom&&g.invites?.[user.uid]==='pending');
    return res.json({ groups,invitations });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to load chat groups.' }); }
});

app.post('/api/chat/groups/create',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),name=sanitizeString(req.body?.name,80),names=Array.isArray(req.body?.usernames)?req.body.usernames.slice(0,30):[];if(!name||!names.length)return res.status(400).json({error:'Enter a group name and at least one username to invite.'});const db=firebaseAdmin.firestore(),ids=[];for(const value of names){const idx=await db.collection('usernameIndex').doc(sanitizeString(value,80).toLowerCase()).get();if(idx.exists&&idx.data().uid!==user.uid)ids.push(idx.data().uid)}const invites=Object.fromEntries([...new Set(ids)].map(id=>[id,'pending']));if(!Object.keys(invites).length)return res.status(400).json({error:'No matching usernames to invite.'});const username=await ensurePublicUsername(user),ref=await db.collection('groups').add({custom:true,name,nameEn:name,ownerId:user.uid,ownerName:username,members:[user.uid],invites,createdAt:firebaseAdmin.firestore.FieldValue.serverTimestamp()});return res.json({ok:true,id:ref.id});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to create group chat.'});}});
app.post('/api/chat/groups/:id/invite-response',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),accept=req.body?.accept===true,ref=firebaseAdmin.firestore().collection('groups').doc(sanitizeString(req.params.id,160)),snap=await ref.get();if(!snap.exists||snap.data().invites?.[user.uid]!=='pending')return res.status(404).json({error:'Group invitation not found.'});await ref.update({[`invites.${user.uid}`]:accept?'accepted':'declined',...(accept?{members:firebaseAdmin.firestore.FieldValue.arrayUnion(user.uid)}:{})});return res.json({ok:true});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to respond to invitation.'});}});
app.post('/api/chat/groups/:id/leave',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),ref=firebaseAdmin.firestore().collection('groups').doc(sanitizeString(req.params.id,160)),snap=await ref.get();if(!snap.exists||!snap.data().custom||!snap.data().members?.includes(user.uid))return res.status(404).json({error:'Group chat not found.'});await ref.update({members:firebaseAdmin.firestore.FieldValue.arrayRemove(user.uid)});return res.json({ok:true});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to leave group chat.'});}});

app.post('/api/chat/profile',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),username=await ensurePublicUsername(user),profile=await firebaseAdmin.firestore().collection('users').doc(user.uid).get();return res.json({username,mutedUntil:Number(profile.data()?.mutedUntil)||0});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to create your username.'});}});

app.get('/api/chat/feed',async(req,res)=>{try{await ensureFirebaseAdminInit();await verifyFirebaseUser(req);const db=firebaseAdmin.firestore(),snap=await db.collection('feedPosts').orderBy('createdAt','desc').limit(100).get(),posts=[];for(const d of snap.docs){const c=await d.ref.collection('comments').orderBy('createdAt','asc').get();posts.push({id:d.id,...d.data(),comments:c.docs.map(x=>({id:x.id,...x.data()}))})}return res.json({posts});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to load posts.'});}});
app.post('/api/chat/feed/posts',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),title=sanitizeString(req.body?.title,150),text=sanitizeString(req.body?.text,3000),categories=Array.isArray(req.body?.categories)?req.body.categories.map(x=>sanitizeString(x,40)).filter(x=>['talkabout','mental-health','relationships','general-chat','loneliness','ask-for-help','srh','other'].includes(x)).slice(0,5):[];if(!title||!text)return res.status(400).json({error:'Add a title and write your post.'});if(!categories.length)return res.status(400).json({error:'Choose at least one category.'});const db=firebaseAdmin.firestore(),username=await ensurePublicUsername(user),ref=await db.collection('feedPosts').add({title,text,categories,authorId:user.uid,authorName:username,createdAt:firebaseAdmin.firestore.FieldValue.serverTimestamp()});return res.json({ok:true,id:ref.id});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to publish post.'});}});
app.post('/api/chat/feed/posts/:id/comments',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),text=sanitizeString(req.body?.text,3000),replyToId=sanitizeString(req.body?.replyToId,160);if(!text)return res.status(400).json({error:'Write a comment first.'});const post=firebaseAdmin.firestore().collection('feedPosts').doc(sanitizeString(req.params.id,160));if(!(await post.get()).exists)return res.status(404).json({error:'Post not found.'});const username=await ensurePublicUsername(user),ref=await post.collection('comments').add({text,authorId:user.uid,authorName:username,...(replyToId?{replyToId}:{}),createdAt:firebaseAdmin.firestore.FieldValue.serverTimestamp()});return res.json({ok:true,id:ref.id});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to add comment.'});}});

app.post('/api/chat/friends',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),username=sanitizeString(req.body?.username,80).toLowerCase();const db=firebaseAdmin.firestore(),matches=await db.collection('usernameIndex').doc(username).get();if(!matches.exists||matches.data().uid===user.uid)return res.status(404).json({error:'Enter another user’s exact username.'});const other=matches.data().uid,chatId=[user.uid,other].sort().join('_');await db.collection('chats').doc(chatId).set({members:[user.uid,other],updatedAt:firebaseAdmin.firestore.FieldValue.serverTimestamp()},{merge:true});return res.json({ok:true});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to add friend.'});}});

app.get('/api/chat/users', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const db=firebaseAdmin.firestore(),snap=await db.collection('chats').where('members','array-contains',user.uid).get(),ids=new Set(snap.docs.flatMap(d=>(d.data().members||[]).filter(id=>id!==user.uid))),users=[];
    for(const id of ids){const d=await db.collection('users').doc(id).get();if(d.exists)users.push({uid:id,username:sanitizeString(d.data().username||'User',80)});}
    return res.json({ users });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to load chat users.' }); }
});

app.get('/api/chat/messages', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const type = req.query.chatType === 'group' ? 'group' : 'private';
    const chatId = sanitizeString(req.query.chatId, 160);
    if (!chatId) return res.status(400).json({ error: 'A conversation is required.' });
    const db = firebaseAdmin.firestore();
    let ref;
    if (type === 'group') {
      const group = await db.collection('groups').doc(chatId).get();
      if (!group.exists) return res.status(404).json({ error: 'Group not found.' });
      if(group.data().custom&&!group.data().members?.includes(user.uid))return res.status(403).json({error:'You are not a member of this group chat.'});
      ref = group.ref.collection('messages');
    } else {
      if (!(await userIsChatMember(db,chatId,user.uid))) return res.status(403).json({ error: 'You are not a member of this conversation.' });
      ref = db.collection('chats').doc(chatId).collection('messages');
    }
    const snap = await ref.orderBy('createdAt', 'asc').limitToLast(200).get();
    return res.json({ messages: snap.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to load messages.' }); }
});

app.post('/api/chat/reactions', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const type = req.body?.chatType === 'group' ? 'group' : 'private';
    const chatId = sanitizeString(req.body?.chatId, 160);
    const messageId = sanitizeString(req.body?.messageId, 160);
    const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji.trim() : '';
    const emojiSegments = emoji && typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(emoji)] : [];
    const keycapEmoji = /^[0-9#*]\uFE0F?\u20E3$/u.test(emoji);
    const isEmoji = emoji.length <= 32 && emojiSegments.length === 1 && (/[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(emoji) || keycapEmoji);
    if (!chatId || !messageId || !isEmoji) return res.status(400).json({ error: 'A conversation, message, and single emoji reaction are required.' });
    const db = firebaseAdmin.firestore();
    let messageRef;
    if (type === 'group') {
      const group = await db.collection('groups').doc(chatId).get();
      if (!group.exists) return res.status(404).json({ error: 'Group not found.' });
      if(group.data().custom&&!group.data().members?.includes(user.uid))return res.status(403).json({error:'You are not a member of this group chat.'});
      messageRef = group.ref.collection('messages').doc(messageId);
    } else {
      if (!(await userIsChatMember(db,chatId,user.uid))) return res.status(403).json({ error: 'You are not a member of this conversation.' });
      messageRef = db.collection('chats').doc(chatId).collection('messages').doc(messageId);
    }
    const message = await messageRef.get();
    if (!message.exists) return res.status(404).json({ error: 'Message not found.' });
    await messageRef.update({ [`reactions.${emoji}`]: firebaseAdmin.firestore.FieldValue.arrayUnion(user.uid) });
    return res.json({ ok: true });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to save reaction.' }); }
});

app.post('/api/chat/reports', async (req,res) => {
  try { await ensureFirebaseAdminInit(); const user=await verifyFirebaseUser(req); const targetId=sanitizeString(req.body?.targetId,160), messageId=sanitizeString(req.body?.messageId,160), chatType=req.body?.chatType==='group'?'group':'private', chatId=sanitizeString(req.body?.chatId,160), reason=sanitizeString(req.body?.reason,300); if(!targetId||!messageId||!chatId) return res.status(400).json({error:'Message details are required.'}); const db=firebaseAdmin.firestore();if(chatType==='private'&&!(await userIsChatMember(db,chatId,user.uid)))return res.status(403).json({error:'You are not a member of this conversation.'});if(chatType==='group'&&!(await userCanUseGroup(db,chatId,user.uid)))return res.status(403).json({error:'You are not a member of this group chat.'});const messageRef=chatType==='group'?db.collection('groups').doc(chatId).collection('messages').doc(messageId):db.collection('chats').doc(chatId).collection('messages').doc(messageId);const message=await messageRef.get();if(!message.exists)return res.status(404).json({error:'Message not found.'});const messageData=message.data();const ref=await db.collection('chatReports').add({reporterId:user.uid,targetId:messageData.senderId||targetId,messageId,chatType,chatId,messageText:sanitizeString(messageData.text,3000),reason,status:'open',createdAt:firebaseAdmin.firestore.FieldValue.serverTimestamp()}); return res.json({ok:true,id:ref.id}); }
  catch(e){return res.status(e.status||500).json({error:e.message||'Unable to submit report.'});}
});
app.post('/api/chat/messages',async(req,res)=>{try{await ensureFirebaseAdminInit();const user=await verifyFirebaseUser(req),type=req.body?.chatType==='group'?'group':'private',chatId=sanitizeString(req.body?.chatId,160),text=sanitizeString(req.body?.text,3000);if(!chatId||!text)return res.status(400).json({error:'A conversation and message are required.'});const db=firebaseAdmin.firestore();if(type==='private'&&!(await userIsChatMember(db,chatId,user.uid)))return res.status(403).json({error:'You are not a member of this conversation.'});if(type==='group'&&!(await userCanUseGroup(db,chatId,user.uid)))return res.status(403).json({error:'You are not a member of this group chat.'});const profile=await db.collection('users').doc(user.uid).get();if(Number(profile.data()?.mutedUntil)>Date.now())return res.status(403).json({error:'Your account is temporarily muted.'});const now=Date.now(),times=(chatSendWindows.get(user.uid)||[]).filter(t=>now-t<60000);if(times.length>=12)return res.status(429).json({error:'Please wait before sending more messages.'});times.push(now);chatSendWindows.set(user.uid,times);const payload={text,senderId:user.uid,senderName:req.body?.senderName==='Anonymous'?'Anonymous':sanitizeString(profile.data()?.username||user.name||'User',80),createdAt:firebaseAdmin.firestore.FieldValue.serverTimestamp(),...(req.body?.replyToId?{replyToId:sanitizeString(req.body.replyToId,160),replyText:sanitizeString(req.body.replyText,3000)}:{}),...(Number.isFinite(Number(req.body?.expiresAt))?{expiresAt:Number(req.body.expiresAt)}:{})};const ref=type==='group'?db.collection('groups').doc(chatId).collection('messages'):db.collection('chats').doc(chatId).collection('messages');const saved=await ref.add(payload);return res.json({ok:true,id:saved.id});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to send message.'});}});
app.get('/api/admin/chat-reports', async(req,res)=>{try{await ensureFirebaseAdminInit();await verifyAdmin(req);const snap=await firebaseAdmin.firestore().collection('chatReports').orderBy('createdAt','desc').limit(200).get();const medicines=await firebaseAdmin.firestore().collection('medicines').get();return res.json({reports:snap.docs.map(d=>({id:d.id,...d.data()})),medicines:medicines.empty?DEFAULT_MEDICINES:[...DEFAULT_MEDICINES.map(base=>medicines.docs.map(d=>({id:d.id,...d.data()})).find(m=>m.name===base.name)||base),...medicines.docs.map(d=>({id:d.id,...d.data()})).filter(m=>!DEFAULT_MEDICINES.some(base=>base.name===m.name))].filter(m=>m.active!==false)});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to load reports.'});}});
app.post('/api/admin/chat-mute/:uid',async(req,res)=>{try{await ensureFirebaseAdminInit();await verifyAdmin(req);const uid=sanitizeString(req.params.uid,160);await firebaseAdmin.firestore().collection('users').doc(uid).set({mutedUntil:Date.now()+Math.min(168,Math.max(1,Number(req.body?.hours)||24))*3600000},{merge:true});return res.json({ok:true});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to mute user.'});}});
app.post('/api/admin/chat-delete-message',async(req,res)=>{try{await ensureFirebaseAdminInit();await verifyAdmin(req);const type=req.body?.chatType==='group'?'group':'private',chatId=sanitizeString(req.body?.chatId,160),messageId=sanitizeString(req.body?.messageId,160);if(!chatId||!messageId)return res.status(400).json({error:'Message details are required.'});const path=type==='group'?`groups/${chatId}/messages/${messageId}`:`chats/${chatId}/messages/${messageId}`;await firebaseAdmin.firestore().doc(path).delete();return res.json({ok:true});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to delete message.'});}});
app.post('/api/admin/medicines',async(req,res)=>{try{await ensureFirebaseAdminInit();await verifyAdmin(req);const name=sanitizeString(req.body?.name,120),price=Number(req.body?.price),requiresPrescription=!!req.body?.requiresPrescription;if(!name||!Number.isFinite(price)||price<0||price>10000000)return res.status(400).json({error:'Enter a medicine name and valid price.'});const db=firebaseAdmin.firestore(),ref=db.collection('medicines').doc(name.toLowerCase().replace(/[^a-z0-9]+/g,'-'));await ref.set({name,price,requiresPrescription,active:true,updatedAt:firebaseAdmin.firestore.FieldValue.serverTimestamp()},{merge:true});return res.json({ok:true});}catch(e){return res.status(e.status||500).json({error:e.message||'Unable to save medicine.'});}});

const DATA_DIR = path.join(__dirname, 'data');
const PERIODS_FILE = path.join(DATA_DIR, 'periods.json');

function ensureFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(PERIODS_FILE)) {
    fs.writeFileSync(PERIODS_FILE, JSON.stringify({ records: [] }, null, 2), 'utf-8');
  }
}

function sanitizeString(s, maxLen = 200) {
  if (typeof s !== 'string') return '';
  const trimmed = s.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function sanitizeISODate(s) {
  if (typeof s !== 'string') return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  // Keep as ISO date (yyyy-mm-dd)
  return d.toISOString().slice(0, 10);
}

function sanitizeInt(n, fallback) {
  const v = typeof n === 'number' ? n : parseInt(n, 10);
  return Number.isFinite(v) ? v : fallback;
}

function normalizeInstitutionName(value) {
  return sanitizeString(value, 120).replace(/\s+/g, ' ');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function passwordMatches(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  const [salt, expected] = storedHash.split(':');
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64).toString('hex');
  return actual.length === expected.length && crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

const INSTITUTION_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
function institutionSessionSecret() {
  return process.env.INSTITUTION_SESSION_SECRET || process.env.FIREBASE_PROJECT_ID || 'change-this-in-production';
}
function createInstitutionSession(institutionId) {
  const payload = Buffer.from(JSON.stringify({ institutionId, expiresAt: Date.now() + INSTITUTION_SESSION_TTL_MS })).toString('base64url');
  const signature = crypto.createHmac('sha256', institutionSessionSecret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function readInstitutionSession(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', institutionSessionSecret()).update(payload).digest('base64url');
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return session?.institutionId && session.expiresAt > Date.now() ? session : null;
  } catch { return null; }
}

// ===== Firebase Admin (server-side) =====
const adminEmailAllowed = process.env.ADMIN_EMAIL || 'admin@urungano.com';
function getAdminAllowedEmails() {
  // Keep the primary ADMIN_EMAIL authorized even when a deployment also sets
  // ADMIN_EMAILS. Previously ADMIN_EMAILS replaced it completely, which could
  // lock the configured admin out of newly added admin-only endpoints.
  const extra = typeof process.env.ADMIN_EMAILS === 'string' ? process.env.ADMIN_EMAILS.split(',') : [];
  return [...extra, adminEmailAllowed, 'admin@urungano.com']
    .map(email => String(email || '').trim().toLowerCase())
    .filter(Boolean)
    .filter((email, index, list) => list.indexOf(email) === index);
}


function safeToString(v) {
  try {
    if (typeof v === 'string') return v;
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}


let firebaseAdmin = null;
try {
  firebaseAdmin = require('firebase-admin');
} catch (e) {
  // If firebase-admin isn't installed yet, startup will still work for period saver.
  // Therapist creation endpoint will fail with a clear error.
}

let firebaseInitialized = false;
async function ensureFirebaseAdminInit() {
  if (firebaseInitialized) return;
  if (!firebaseAdmin) throw new Error('firebase-admin is not installed.');

  // Support multiple env var names for the service account JSON
  function getServiceAccountJsonString() {
    if (process.env.serviceAccountKey) return process.env.serviceAccountKey;
    if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) return process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      const gac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
      if (typeof gac === 'string' && gac.trim().startsWith('{')) return gac;
    }
    return null;
  }

  let credential = null;
  let serviceAccountParsed = null;

  const jsonString = getServiceAccountJsonString();

  if (jsonString) {
    try {
      serviceAccountParsed = JSON.parse(jsonString);
      credential = firebaseAdmin.credential.cert(serviceAccountParsed);
    } catch (e) {
      throw new Error(
        'Failed to parse service account JSON from environment variable. ' +
        'Make sure the full JSON is pasted correctly (including the private_key).'
      );
    }
  } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    // Treat as a file path
    const gac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    const absPath = path.isAbsolute(gac) ? gac : path.join(process.cwd(), gac);
    if (!fs.existsSync(absPath)) {
      throw new Error(`GOOGLE_APPLICATION_CREDENTIALS file not found: ${absPath}`);
    }
    const raw = fs.readFileSync(absPath, 'utf8');
    serviceAccountParsed = JSON.parse(raw);
    credential = firebaseAdmin.credential.cert(serviceAccountParsed);
  } else {
    // Local development fallback
    const localKeyPath = path.join(__dirname, 'serviceAccountKey.json');
    if (fs.existsSync(localKeyPath)) {
      const raw = fs.readFileSync(localKeyPath, 'utf8');
      serviceAccountParsed = JSON.parse(raw);
      credential = firebaseAdmin.credential.cert(serviceAccountParsed);
    } else {
      throw new Error(
        'No Firebase credentials found. ' +
        'Set the environment variable "serviceAccountKey" (or FIREBASE_SERVICE_ACCOUNT_JSON) ' +
        'with the full service account JSON, or place serviceAccountKey.json in the project root.'
      );
    }
  }

  // Get project ID
  const projectId =
    process.env.FIREBASE_PROJECT_ID ||
    (serviceAccountParsed && (serviceAccountParsed.project_id || serviceAccountParsed.projectId)) ||
    null;

  if (!projectId) {
    throw new Error(
      'Could not determine Firebase project ID. ' +
      'Set FIREBASE_PROJECT_ID=urungano-chat-50d62 in Vercel environment variables.'
    );
  }

  if (!credential) {
    throw new Error('Firebase credential could not be created.');
  }

  // Initialize only once
  if (!firebaseAdmin.apps || firebaseAdmin.apps.length === 0) {
    firebaseAdmin.initializeApp({ credential, projectId });
  }

  firebaseInitialized = true;
}


async function verifyFirebaseUser(req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null;
  if (!token) {
    const error = new Error('Missing Authorization Bearer token.');
    error.status = 401;
    throw error;
  }
  try {
    return await firebaseAdmin.auth().verifyIdToken(token);
  } catch {
    const error = new Error('Invalid Firebase ID token.');
    error.status = 401;
    throw error;
  }
}

async function verifyAdmin(req) {
  const decoded = await verifyFirebaseUser(req);
  const allowedEmails = getAdminAllowedEmails();
  const emailMatches = !!decoded?.email && allowedEmails.includes(String(decoded.email).trim().toLowerCase());
  // Firebase ID tokens normally include email, but UID is the authoritative
  // account identifier. Looking it up also handles deployments where the token
  // does not expose an email claim as expected.
  let uidMatches = false;
  if (!emailMatches && decoded?.uid) {
    for (const email of allowedEmails) {
      try {
        const configuredAdmin = await firebaseAdmin.auth().getUserByEmail(email);
        if (configuredAdmin.uid === decoded.uid) { uidMatches = true; break; }
      } catch (e) {
        if (e?.code !== 'auth/user-not-found') throw e;
      }
    }
  }
  if (!emailMatches && !uidMatches) {
    console.warn('Institution admin authorization rejected', { uid: decoded?.uid || null, email: decoded?.email || null, allowedEmails });
    const error = new Error('Forbidden: admin access required.');
    error.status = 403;
    throw error;
  }
  return decoded;
}

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

// Aggregate anonymous page views for the admin dashboard.
app.post('/api/analytics/page-view', async (_req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await firebaseAdmin.firestore().collection('analytics').doc('site').set({
      totalPageViews: firebaseAdmin.firestore.FieldValue.increment(1)
    }, { merge: true });
    return res.json({ ok: true });
  } catch (e) {
    console.error('Unable to record page view', e);
    return res.status(500).json({ error: 'Unable to record page view.' });
  }
});

app.get('/api/admin/dashboard-stats', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const analytics = await firebaseAdmin.firestore().collection('analytics').doc('site').get();
    return res.json({ stats: { pageViews: Number(analytics.data()?.totalPageViews || 0) } });
  } catch (e) {
    console.error('Unable to load admin dashboard stats', e);
    return res.status(e.status || 500).json({ error: e.message || 'Unable to load dashboard statistics.' });
  }
});

// Doctor directory is public; all writes and operational data stay admin-only.
app.get('/api/doctors', async (_req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const snap = await firebaseAdmin.firestore().collection('doctors').orderBy('name').get();
    return res.json({ doctors: snap.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (e) { return res.status(500).json({ error: e.message || 'Unable to load doctors.' }); }
});

app.get('/api/doctor-bookings', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const snap = await firebaseAdmin.firestore().collection('users').doc(user.uid).collection('doctorBookings').get();
    return res.json({ bookings: snap.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to load bookings.' }); }
});

app.post('/api/doctor-bookings', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const doctorId = sanitizeString(req.body?.doctorId, 150);
    const phone = sanitizeString(req.body?.phone, 40);
    if (!doctorId || !phone) return res.status(400).json({ error: 'Choose a doctor and enter your payment phone number.' });
    const db = firebaseAdmin.firestore();
    const doctor = await db.collection('doctors').doc(doctorId).get();
    if (!doctor.exists) return res.status(404).json({ error: 'Doctor not found.' });
    const ref = await db.collection('users').doc(user.uid).collection('doctorBookings').add({ doctorId, phone, status: 'pending', paymentConfirmed: false, createdAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true, id: ref.id });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to create booking.' }); }
});

app.get('/api/admin/health-services', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const db = firebaseAdmin.firestore();
    const [doctorsSnap, ordersSnap, usersSnap] = await Promise.all([
      db.collection('doctors').orderBy('name').get(),
      db.collection('pharmacyOrders').get(),
      db.collection('users').get()
    ]);
    const doctorBookings = [];
    for (const userDoc of usersSnap.docs) {
      const bookings = await userDoc.ref.collection('doctorBookings').get();
      bookings.docs.forEach(doc => doctorBookings.push({ uid: userDoc.id, id: doc.id, ...doc.data() }));
    }
    return res.json({
      doctors: doctorsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })),
      orders: ordersSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })),
      doctorBookings
    });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to load health service data.' }); }
});

app.post('/api/admin/doctors', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const name = sanitizeString(req.body?.name, 120);
    const expertise = sanitizeString(req.body?.expertise, 180);
    const whatsapp = sanitizeString(req.body?.whatsapp, 40);
    const bio = sanitizeString(req.body?.bio, 500);
    if (!name || !expertise || !whatsapp) return res.status(400).json({ error: 'Name, expertise, and WhatsApp number are required.' });
    const ref = await firebaseAdmin.firestore().collection('doctors').add({ name, expertise, whatsapp, bio, createdAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true, id: ref.id });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to add doctor.' }); }
});

app.post('/api/admin/doctor-bookings/:uid/:id/confirm', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const ref = firebaseAdmin.firestore().collection('users').doc(sanitizeString(req.params.uid, 150)).collection('doctorBookings').doc(sanitizeString(req.params.id, 150));
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Doctor booking not found.' });
    await ref.update({ paymentConfirmed: true, status: 'confirmed', confirmedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to confirm payment.' }); }
});

const LAB_TESTS = ['Blood sugar', 'Liver function', 'Heart function', 'Kidney test', 'Diabetes', 'X-ray test'];

app.get('/api/lab-hospitals', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const test = sanitizeString(req.query.test, 80);
    if (!LAB_TESTS.includes(test)) return res.status(400).json({ error: 'Choose a valid lab test.' });
    const snap = await firebaseAdmin.firestore().collection('labHospitals').where('tests', 'array-contains', test).get();
    return res.json({ hospitals: snap.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (e) { return res.status(500).json({ error: e.message || 'Unable to find hospitals.' }); }
});

app.get('/api/lab-bookings', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const snap = await firebaseAdmin.firestore().collection('labBookings').where('userId', '==', user.uid).get();
    return res.json({ bookings: snap.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to load lab bookings.' }); }
});

app.post('/api/lab-bookings', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const test = sanitizeString(req.body?.test, 80);
    const hospitalId = sanitizeString(req.body?.hospitalId, 150);
    const phone = sanitizeString(req.body?.phone, 40);
    if (!LAB_TESTS.includes(test) || !hospitalId || !phone) return res.status(400).json({ error: 'Choose a valid test and hospital, and enter your payment phone number.' });
    const db = firebaseAdmin.firestore();
    const hospitalSnap = await db.collection('labHospitals').doc(hospitalId).get();
    if (!hospitalSnap.exists || !(hospitalSnap.data().tests || []).includes(test)) return res.status(400).json({ error: 'That hospital does not provide the selected test.' });
    const ref = await db.collection('labBookings').add({ userId: user.uid, test, hospitalId, hospitalName: hospitalSnap.data().name, hospitalAddress: hospitalSnap.data().address, phone, status: 'pending_payment_review', paymentPhone: phone, paymentCode: '*182*8*1*34345*10000#', createdAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true, id: ref.id });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to create lab booking.' }); }
});

app.get('/api/admin/lab-services', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const db = firebaseAdmin.firestore();
    const [hospitalsSnap, bookingsSnap] = await Promise.all([db.collection('labHospitals').orderBy('name').get(), db.collection('labBookings').get()]);
    const bookings = bookingsSnap.docs.map(doc => ({ id: doc.id, uid: doc.data().userId, ...doc.data() }));
    return res.json({ hospitals: hospitalsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })), bookings });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to load lab services.' }); }
});

app.post('/api/admin/lab-hospitals', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const name = sanitizeString(req.body?.name, 160);
    const address = sanitizeString(req.body?.address, 300);
    const tests = Array.isArray(req.body?.tests) ? [...new Set(req.body.tests.filter(test => LAB_TESTS.includes(test)))] : [];
    if (!name || !address || !tests.length) return res.status(400).json({ error: 'Enter the hospital name and address, and select at least one test.' });
    const ref = await firebaseAdmin.firestore().collection('labHospitals').add({ name, address, tests, createdAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true, id: ref.id });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to add hospital.' }); }
});

app.post('/api/admin/lab-bookings/:uid/:id/approve', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const ref = firebaseAdmin.firestore().collection('labBookings').doc(sanitizeString(req.params.id, 150));
    const snap = await ref.get();
    if (!snap.exists || snap.data().userId !== sanitizeString(req.params.uid, 150)) return res.status(404).json({ error: 'Lab booking not found.' });
    const booking = snap.data();
    if (booking.status !== 'pending_payment_review') return res.status(409).json({ error: 'This booking is no longer awaiting payment approval.' });
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kigali', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const dateParts = Object.fromEntries(parts.map(part => [part.type, part.value]));
    const nextDay = new Date(Date.UTC(Number(dateParts.year), Number(dateParts.month) - 1, Number(dateParts.day) + 1));
    const appointmentDate = nextDay.toISOString().slice(0, 10);
    // Rwanda uses UTC+2 year-round; 08:00 Africa/Kigali is 06:00 UTC.
    const appointmentAt = new Date(`${appointmentDate}T06:00:00.000Z`);
    await ref.update({ status: 'confirmed', paymentApproved: true, paymentApprovedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(), appointmentDate, appointmentTime: '08:00', appointmentTimezone: 'Africa/Kigali', appointmentAt });
    return res.json({ ok: true, appointmentDate, appointmentTime: '08:00', appointmentTimezone: 'Africa/Kigali', hospitalName: booking.hospitalName, hospitalAddress: booking.hospitalAddress, test: booking.test });
  } catch (e) { return res.status(e.status || 500).json({ error: e.message || 'Unable to approve lab payment.' }); }
});

// ===== Therapist creation endpoint =====
app.post('/api/admin/therapists/create', async (req, res) => {
  try {
    if (!firebaseAdmin) {
      return res.status(500).json({ error: 'firebase-admin is not installed on the server.' });
    }


    // DEBUG env (keep minimal - remove once fixed)
    console.log('DEBUG env:', {
      FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID,
      GOOGLE_APPLICATION_CREDENTIALS: process.env.GOOGLE_APPLICATION_CREDENTIALS,
    });

    await ensureFirebaseAdminInit();


    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null;
    console.log('DEBUG authHeader present:', !!authHeader, 'tokenLen:', token ? token.length : 0);

    if (!token) {
      return res.status(401).json({ error: 'Missing Authorization Bearer token.' });
    }

    const adminEmails = getAdminAllowedEmails();
    console.log('DEBUG allowed admin emails:', adminEmails);


    let decoded;
    try {
      decoded = await firebaseAdmin.auth().verifyIdToken(token);
    } catch (e) {
      // Make token errors explicit for the frontend (instead of generic 500)
      const code = e?.code || '';
      if (code.startsWith('auth/')) {
        return res.status(401).json({ error: 'Invalid Firebase ID token. Ensure the frontend sends currentUser.getIdToken() as Authorization: Bearer <token>.' });
      }
      throw e;
    }
    const email = decoded?.email;

    // Admin authorization: allow any email in ADMIN_EMAILS (comma-separated) or fallback to ADMIN_EMAIL.
    // This prevents hard failures when the configured admin email differs from the default string.
    const allowedEmails = getAdminAllowedEmails();
    const isAllowed = !!email && allowedEmails.includes(String(email).trim().toLowerCase());

    console.log('DEBUG therapist auth:', {
      uid: decoded?.uid,
      email,
      allowedEmails
    });

    if (!isAllowed) {
      return res.status(403).json({
        error: 'Forbidden: admin email not allowed to create therapists.',
        allowedEmails
      });
    }


    const body = req.body || {};
    const username = sanitizeString(body?.username, 100);
    const password = (body?.password || '').toString();
    const emailTherapist = sanitizeString(body?.email, 250);
    const institution = sanitizeString(body?.institution, 150);
    const yearsOfExperience = sanitizeInt(body?.yearsOfExperience, null);

    if (!username || !emailTherapist || !password || !institution || yearsOfExperience === null) {
      return res.status(400).json({ error: 'Missing/invalid fields: username, password, email, institution, yearsOfExperience.' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    // Create Firebase Auth user
    const userRecord = await firebaseAdmin.auth().createUser({
      email: emailTherapist,
      password,
      displayName: username
    });

    // Create Firestore doc (collection auto-creates)
    const db = firebaseAdmin.firestore();
    await db.collection('therapists').doc(userRecord.uid).set({
      uid: userRecord.uid,
      username,
      email: emailTherapist,
      institution,
      yearsOfExperience,
      createdAt: firebaseAdmin.firestore.FieldValue.serverTimestamp()
    });

    return res.json({ ok: true, uid: userRecord.uid });
  } catch (e) {
    console.error(e);
    const msg = e?.message || 'Failed to create therapist.';
    return res.status(500).json({ error: msg });
  }
});

// ===== Institution accounts and aggregate analytics =====
app.get('/api/institutions', async (_req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const snapshot = await firebaseAdmin.firestore().collection('institutions').orderBy('name').get();
    return res.json({ institutions: snapshot.docs.map(doc => ({ id: doc.id, name: doc.data().name })) });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Unable to load institutions.' });
  }
});

app.post('/api/admin/institutions/create', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    await verifyAdmin(req);
    const name = normalizeInstitutionName(req.body?.name);
    const password = String(req.body?.password || '');
    if (!name || password.length < 6) return res.status(400).json({ error: 'Enter an institution name and a password of at least 6 characters.' });

    const db = firebaseAdmin.firestore();
    const existing = await db.collection('institutions').where('name', '==', name).limit(1).get();
    if (!existing.empty) return res.status(409).json({ error: 'An institution with that name already exists.' });
    const ref = db.collection('institutions').doc();
    await ref.set({
      name,
      passwordHash: hashPassword(password),
      createdAt: firebaseAdmin.firestore.FieldValue.serverTimestamp(),
      stats: { accountsCount: 0, totalVisits: 0, pages: {}, quiz: { totalResults: 0, totalScore: 0, byType: {}, bySeverity: {} } }
    });
    return res.json({ ok: true, institution: { id: ref.id, name } });
  } catch (e) {
    console.error(e);
    return res.status(e.status || 500).json({ error: e.message || 'Unable to create institution.' });
  }
});

app.post('/api/institutions/select', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const institutionId = sanitizeString(req.body?.institutionId, 200);
    const db = firebaseAdmin.firestore();
    const institutionRef = db.collection('institutions').doc(institutionId);
    const userRef = db.collection('users').doc(user.uid);
    await db.runTransaction(async transaction => {
      const [institutionSnap, userSnap] = await Promise.all([transaction.get(institutionRef), transaction.get(userRef)]);
      if (!institutionSnap.exists) throw Object.assign(new Error('Institution not found.'), { status: 404 });
      const previousInstitutionId = userSnap.exists ? userSnap.data().institutionId : null;
      transaction.set(userRef, { institutionId, institutionSelectedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      if (previousInstitutionId !== institutionId) {
        transaction.update(institutionRef, { 'stats.accountsCount': firebaseAdmin.firestore.FieldValue.increment(1) });
      }
    });
    return res.json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(e.status || 500).json({ error: e.message || 'Unable to save institution choice.' });
  }
});

app.post('/api/institutions/track', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const user = await verifyFirebaseUser(req);
    const userSnap = await firebaseAdmin.firestore().collection('users').doc(user.uid).get();
    const institutionId = userSnap.exists ? userSnap.data().institutionId : null;
    if (!institutionId) return res.json({ ok: true, tracked: false });

    const page = sanitizeString(req.body?.page, 80).replace(/[^a-zA-Z0-9_-]/g, '_');
    const result = req.body?.result;
    const updates = {};
    if (page) {
      updates['stats.totalVisits'] = firebaseAdmin.firestore.FieldValue.increment(1);
      updates[`stats.pages.${page}`] = firebaseAdmin.firestore.FieldValue.increment(1);
    }
    if (result && typeof result === 'object') {
      const quizType = sanitizeString(result.quizType, 30).replace(/[^a-zA-Z0-9_-]/g, '_');
      const severity = sanitizeString(result.severity, 30).replace(/[^a-zA-Z0-9_-]/g, '_');
      const score = sanitizeInt(result.score, 0);
      updates['stats.quiz.totalResults'] = firebaseAdmin.firestore.FieldValue.increment(1);
      updates['stats.quiz.totalScore'] = firebaseAdmin.firestore.FieldValue.increment(Math.max(0, score));
      if (quizType) updates[`stats.quiz.byType.${quizType}`] = firebaseAdmin.firestore.FieldValue.increment(1);
      if (severity) updates[`stats.quiz.bySeverity.${severity}`] = firebaseAdmin.firestore.FieldValue.increment(1);
    }
    if (Object.keys(updates).length) await firebaseAdmin.firestore().collection('institutions').doc(institutionId).update(updates);
    return res.json({ ok: true, tracked: true });
  } catch (e) {
    console.error(e);
    return res.status(e.status || 500).json({ error: e.message || 'Unable to record aggregate statistics.' });
  }
});

app.post('/api/institutions/login', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const institutionName = normalizeInstitutionName(req.body?.institutionName);
    const password = String(req.body?.password || '');
    if (!institutionName || !password) return res.status(400).json({ error: 'Enter your institution name and password.' });
    // Names are entered manually on the dashboard, so match them without
    // requiring the exact capitalization used when the admin created them.
    const institutions = await firebaseAdmin.firestore().collection('institutions').get();
    const expectedName = institutionName.toLocaleLowerCase();
    const snap = institutions.docs.find(doc => normalizeInstitutionName(doc.data().name).toLocaleLowerCase() === expectedName) || null;
    if (!snap || !passwordMatches(password, snap.data().passwordHash)) return res.status(401).json({ error: 'Invalid institution name or password.' });
    return res.json({ ok: true, session: createInstitutionSession(snap.id), institution: { id: snap.id, name: snap.data().name } });
  } catch (e) {
    console.error(e);
    if (e?.code === 16 || e?.code === 'UNAUTHENTICATED') {
      return res.status(503).json({ error: 'Institution sign-in is temporarily unavailable because Google rejected the server Firebase credentials. Replace the service-account key configured by GOOGLE_APPLICATION_CREDENTIALS, then restart the server.' });
    }
    return res.status(500).json({ error: 'Unable to sign in.' });
  }
});

app.get('/api/institutions/dashboard', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const session = readInstitutionSession(req);
    if (!session) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    const snap = await firebaseAdmin.firestore().collection('institutions').doc(session.institutionId).get();
    if (!snap.exists) return res.status(404).json({ error: 'Institution not found.' });
    const data = snap.data();
    const db = firebaseAdmin.firestore();
    const users = await db.collection('users').where('institutionId', '==', snap.id).get();
    let paidUsers = 0;
    let bookingsMade = 0;
    for (const userDoc of users.docs) {
      const bookings = await db.collection('users').doc(userDoc.id).collection('bookings').get();
      bookingsMade += bookings.size;
      if (bookings.docs.some(booking => booking.data()?.payment?.confirmed === true)) paidUsers += 1;
    }
    return res.json({ institution: { id: snap.id, name: data.name, stats: {
      ...(data.stats || {}), accountsCount: users.size, paidUsers, bookingsMade
    } } });
  } catch (e) {
    console.error('Unable to load institution dashboard', e);
    if (e?.code === 16 || e?.code === 'UNAUTHENTICATED') {
      return res.status(503).json({ error: 'Institution analytics are temporarily unavailable because Google rejected the server Firebase credentials. Replace the service-account key configured by GOOGLE_APPLICATION_CREDENTIALS, then restart the server.' });
    }
    return res.status(500).json({ error: 'Unable to load dashboard.' });
  }
});

app.post('/api/institutions/password', async (req, res) => {
  try {
    await ensureFirebaseAdminInit();
    const session = readInstitutionSession(req);
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!session) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    const ref = firebaseAdmin.firestore().collection('institutions').doc(session.institutionId);
    const snap = await ref.get();
    if (!snap.exists || !passwordMatches(currentPassword, snap.data().passwordHash)) return res.status(401).json({ error: 'Current password is incorrect.' });
    await ref.update({ passwordHash: hashPassword(newPassword), passwordChangedAt: firebaseAdmin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ error: 'Unable to change password.' }); }
});

// ===== Forgot Password / Reset endpoints =====
// Note: Password reset is now handled entirely client-side via Firebase's
// sendPasswordResetEmail() in auth.html. No backend endpoints needed.
// The client-side SDK sends the reset email directly without needing the Admin SDK.

app.post('/api/periods/save', async (req, res) => {
  try {
    ensureFile();

    const body = req.body || {};

    const record = {
      id: Math.random().toString(16).slice(2) + '-' + Date.now().toString(16),
      createdAt: new Date().toISOString(),
      user: {
        name: sanitizeString(body?.user?.name, 200),
        email: sanitizeString(body?.user?.email, 250)
      },
      periods: {
        lmpISO: sanitizeISODate(body?.periods?.lmpISO),
        cycleLength: sanitizeInt(body?.periods?.cycleLength, 28)
      }
    };

    if (!record.periods.lmpISO) {
      return res.status(400).json({ error: 'Invalid lmpISO. Expected ISO date (YYYY-MM-DD).' });
    }

    const raw = fs.readFileSync(PERIODS_FILE, 'utf-8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { records: [] };
    }

    if (!Array.isArray(parsed.records)) parsed.records = [];
    parsed.records.push(record);

    fs.writeFileSync(PERIODS_FILE, JSON.stringify(parsed, null, 2), 'utf-8');

    return res.json({ ok: true, saved: record });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Failed to save period data.' });
  }
});

// Keep page URLs extensionless while continuing to serve the existing .html files.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let requestedUrl;
  try { requestedUrl = new URL(req.url, 'http://localhost'); } catch { return next(); }
  let pathname;
  try { pathname = decodeURIComponent(requestedUrl.pathname); } catch { return next(); }
  if (pathname.toLowerCase().endsWith('.html')) {
    return res.redirect(301, pathname.slice(0, -5) + requestedUrl.search);
  }
  if (path.extname(pathname) || pathname === '/') return next();
  const candidate = path.resolve(__dirname, `.${pathname}.html`);
  const projectRoot = path.resolve(__dirname) + path.sep;
  if (candidate.startsWith(projectRoot) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return res.sendFile(candidate);
  }
  return next();
});

// Serve all static files (HTML, images, etc.)
app.use(express.static(__dirname));

// Homepage
app.get('/', (_req, res) => {
  const indexPath = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  return res.redirect('/urungano.html');
});

// Always export for Vercel
module.exports = app;

// Listen only on your computer
if (!process.env.VERCEL) {
  const PORT = process.env.PORT || 3001;
  app.listen(PORT, () => {
    console.log(`Urungano server listening on http://localhost:${PORT}`);
  });
}
