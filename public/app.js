const $ = s => document.querySelector(s);
let session = sessionStorage.getItem('stockflow-session');
let user, current = 'overview', page = 1, products = [];
const money = n => new Intl.NumberFormat('en-BD', { style: 'currency', currency: 'BDT', maximumFractionDigits: 2 }).format(Number(n) / 100);
const date = s => new Date(s).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const isStaff = () => user && user.role !== 'customer';
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
function notify(message, error = false) { const node = $('#notice'); node.hidden = false; node.textContent = message; node.className = error ? 'error' : ''; }
async function api(path, options = {}) {
 const response = await fetch('/api' + path, { ...options, headers: { 'Content-Type':'application/json', ...(session ? { Authorization:'Bearer ' + session } : {}), ...options.headers } });
 const body = response.status === 204 ? null : await response.json();
 if (!response.ok) {
  if (response.status === 401 && path !== '/auth/login') signOut();
  throw new Error(body?.error?.message || 'Request failed');
 }
 return body;
}
function signOut() { session = null; user = null; sessionStorage.removeItem('stockflow-session'); $('#workspace').hidden = true; $('#login-screen').hidden = false; }
function table(container, columns, rows) {
 $(container).innerHTML = rows.length ? `<table><thead><tr>${columns.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` : '<div class="empty">No records yet.</div>';
}
const badge = value => `<span class="badge ${esc(value)}">${esc(value.replaceAll('_',' '))}</span>`;
function orderRows(orders) { return orders.map(o => `<tr><td><strong>#${esc(o.id.slice(0,8).toUpperCase())}</strong><small>${esc(o.customer_name || '')}</small></td><td>${esc(date(o.created_at))}</td><td>${badge(o.status)}</td><td>${money(o.total_cents)}</td><td><button class="subtle" data-order="${esc(o.id)}">Details →</button></td></tr>`); }
const labels = { overview:['Overview','OPERATIONS AT A GLANCE','The numbers behind your shop.'], inventory:['Inventory','PRODUCTS & AVAILABILITY','Track what is on hand, reserved, and ready to sell.'], orders:['Orders','FROM CHECKOUT TO DELIVERY','Manage reservations and fulfilment in one place.'], ledger:['Stock ledger','A RECORD OF EVERY CHANGE','Receipts, reservations, sales, and adjustments.'], notifications:['Notifications','WORKSPACE UPDATES','Order events delivered by the background worker.'], payments:['Payment review','OWNER OPERATIONS','Simulator payments that require a refund decision.'] };
async function render() {
 const view = current;
 $('#pagination').hidden = !['inventory','orders','ledger'].includes(view);
 $('#page-number').textContent = 'Page ' + page; $('#prev').disabled = page === 1;
 if (view === 'overview') {
  const [d, orders] = await Promise.all([api('/dashboard'),api('/orders?limit=5')]);
  const cards = [['Captured sales',money(d.sales_cents),d.orders+' paid / fulfilled orders'],['Gross profit',money(d.gross_profit_cents),'Before operating expenses'],['Inventory value',money(d.inventory_value_cents),d.units+' units on hand'],['Reserved units',d.reserved,d.refund_required+' payments need review']];
  $('#metrics').innerHTML = cards.map(([l,v,h]) => `<div class="metric"><span class="label">${esc(l)}</span><strong>${esc(v)}</strong><small>${esc(h)}</small></div>`).join('');
  table('#recent-orders',['ORDER','PLACED','STATUS','TOTAL',''],orderRows(orders.items));
 } else if (view === 'inventory') {
  const data = await api(`/products?page=${page}&search=${encodeURIComponent($('#search').value)}`);
  products = data.items; $('#next').disabled = data.items.length < 20;
  table('#inventory-table',['PRODUCT','PRICE','ON HAND','RESERVED','AVAILABLE', ...(isStaff()?['']:[])],data.items.map(p=>`<tr><td><strong>${esc(p.name)}</strong><small>${esc(p.sku)}</small></td><td>${money(p.price_cents)}</td><td>${p.stock}</td><td>${p.reserved}</td><td>${badge(String(p.stock-p.reserved))}</td>${isStaff()?`<td><button class="subtle" data-stock="${p.id}">Adjust stock</button></td>`:''}</tr>`));
 } else if (view === 'orders') {
  const data = await api('/orders?page='+page); $('#next').disabled = data.items.length < 20;
  table('#orders-table',['ORDER','PLACED','STATUS','TOTAL',''],orderRows(data.items));
 } else if (view === 'ledger') {
  const data = await api('/stock-movements?page='+page); $('#next').disabled = data.items.length < 20;
  table('#ledger-table',['PRODUCT','STOCK Δ','RESERVED Δ','REASON','ACTOR','TIME'],data.items.map(m=>`<tr><td><strong>${esc(m.name)}</strong><small>${esc(m.sku)}</small></td><td>${m.stock_delta>0?'+':''}${m.stock_delta}</td><td>${m.reserved_delta>0?'+':''}${m.reserved_delta}</td><td>${esc(m.reason)}</td><td>${esc(m.actor_name || 'System')}</td><td>${esc(date(m.created_at))}</td></tr>`));
 } else if (view === 'notifications') {
  const data = await api('/notifications');
  $('#notifications-list').innerHTML = data.items.length ? data.items.map(n=>`<div class="notification">${esc(n.message)}<small>${esc(date(n.created_at))}</small></div>`).join('') : '<div class="empty">No notifications yet. The worker must be running to deliver events.</div>';
 } else if (view === 'payments') {
  const data = await api('/payments/review');
  table('#payments-table',['EVENT','ORDER','AMOUNT','OUTCOME'],data.items.map(e=>`<tr><td>${esc(e.event_id)}</td><td>${esc(e.order_id.slice(0,8))}</td><td>${money(e.amount_cents)}</td><td>${badge(e.outcome)}</td></tr>`));
 }
}
async function navigate(view) {
 current = view; page = 1;
 const [title, eyebrow, description] = labels[view];
 $('#page-title').textContent = title; $('#breadcrumb').textContent = title; $('#page-eyebrow').textContent = eyebrow; $('#page-description').textContent = description;
 document.querySelectorAll('.view').forEach(n=>n.hidden = n.id !== 'view-'+view);
 document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view === view));
 $('#notice').hidden = true;
 try { await render(); } catch(error) { notify(error.message,true); }
}
async function start() {
 user = await api('/me');
 $('#account-name').textContent = `${user.name} · ${user.role}`;
 $('.staff-only'); document.querySelectorAll('.staff-only').forEach(n=>n.hidden = !isStaff());
 document.querySelectorAll('.owner-only').forEach(n=>n.hidden = user.role !== 'owner');
 $('#login-screen').hidden = true; $('#workspace').hidden = false;
 await navigate(isStaff() ? 'overview' : 'inventory');
}
$('#login-form').onsubmit = async event => {
 event.preventDefault(); const button = event.target.querySelector('button'); button.disabled = true; $('#login-error').textContent = '';
 try { const body = await api('/auth/login',{ method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(event.target))) }); session = body.token; sessionStorage.setItem('stockflow-session',session); event.target.reset(); await start(); }
 catch(error) { $('#login-error').textContent = error.message; } finally { button.disabled = false; }
};
$('#logout').onclick = async () => { try { await api('/auth/logout',{method:'POST'}); signOut(); } catch(error) { notify(error.message,true); } };
$('#refresh').onclick = () => render().catch(e=>notify(e.message,true));
$('#prev').onclick = () => { if(page>1) page--; render().catch(e=>notify(e.message,true)); };
$('#next').onclick = () => { page++; render().catch(e=>notify(e.message,true)); };
let searchTimer;
$('#search').oninput = () => { clearTimeout(searchTimer); searchTimer=setTimeout(()=>{page=1; render().catch(e=>notify(e.message,true));},300); };
$('#close-modal').onclick = () => $('#modal').close();
function modal(title, html, submit) {
 $('#modal-title').textContent = title; $('#modal-form').innerHTML = html; $('#modal-error').textContent = '';
 $('#modal-form').onsubmit = async event => {
  event.preventDefault(); const button = event.target.querySelector('[type="submit"]'); if(button) button.disabled = true;
  try { await submit(new FormData(event.target)); $('#modal').close(); await render(); notify('Changes saved.'); }
  catch(error) { $('#modal-error').textContent = error.message; }
  finally { if(button) button.disabled = false; }
 };
 $('#modal').showModal();
}
$('#add-product').onclick = () => modal('Add product', `<label>Product name<input name="name" required maxlength="150"></label><label>SKU<input name="sku" required maxlength="64"></label><div class="form-row"><label>Selling price (BDT)<input name="price" type="number" min="0" max="100000" step="0.01" required></label><label>Unit cost (BDT)<input name="cost" type="number" min="0" max="100000" step="0.01" required></label></div><p class="hint">New products start at zero stock. Record a stock receipt after creating the product.</p><div class="form-actions"><button class="primary" type="submit">Create product</button></div>`, data => api('/products',{method:'POST',body:JSON.stringify({name:data.get('name'),sku:data.get('sku'),priceCents:Math.round(Number(data.get('price'))*100),costCents:Math.round(Number(data.get('cost'))*100)})}));
async function stock(id) {
 const p = products.find(p=>p.id===id);
 modal('Adjust '+p.name,`<p class="muted">${p.stock} on hand · ${p.reserved} reserved</p><label>Quantity change<input name="delta" type="number" min="-1000000" max="1000000" step="1" placeholder="e.g. 10 or -2" required></label><label>Reason<input name="reason" minlength="3" maxlength="300" placeholder="e.g. Supplier delivery" required></label><button class="primary" type="submit">Record adjustment</button>`,data=>api('/products/'+id+'/stock',{method:'POST',body:JSON.stringify({delta:Number(data.get('delta')),reason:data.get('reason')})}));
}
$('#new-order').onclick = async () => {
 try {
  const catalog = (await api('/products?limit=100')).items;
  const cart = new Map(); const key = crypto.randomUUID();
  modal('New order', `<label>Product<select id="cart-product">${catalog.map(p=>`<option value="${p.id}">${esc(p.name)} · ${money(p.price_cents)} · ${p.stock-p.reserved} available</option>`).join('')}</select></label><div class="form-row"><label>Quantity<input id="cart-quantity" type="number" value="1" min="1" max="1000"></label><div><button type="button" class="secondary" id="cart-add">+ Add line</button></div></div><div id="cart-lines"></div><p class="hint">The server rechecks availability and prices when reserving stock. This order belongs to the signed-in account.</p><button type="submit" class="primary">Reserve order</button>`,async()=>{
   if(!cart.size) throw new Error('Add at least one product.');
   await api('/orders',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({items:[...cart].map(([productId,quantity])=>({productId,quantity}))})});
  });
  const draw = () => { $('#cart-lines').innerHTML=[...cart].map(([id,qty])=>`<div class="cart-line"><span>${esc(catalog.find(p=>p.id===id).name)} × ${qty}</span><button type="button" class="subtle" data-remove="${id}">Remove</button></div>`).join(''); };
  $('#cart-add').onclick = () => { const id=$('#cart-product').value; const qty=Number($('#cart-quantity').value); if(!id || !Number.isInteger(qty)||qty<1||qty>1000){$('#modal-error').textContent='Choose a product and quantity from 1 to 1000.';return;} cart.set(id,qty);draw(); };
  $('#cart-lines').onclick = e=>{ const button=e.target.closest('[data-remove]');if(button){cart.delete(button.dataset.remove);draw();} };
 } catch(error) { notify(error.message,true); }
};
async function details(id) {
 const o = await api('/orders/'+id);
 modal('Order #'+id.slice(0,8).toUpperCase(),`<div class="detail">${badge(o.status)}<p><code>${esc(id)}</code></p>${o.items.map(i=>`<p>${esc(i.name)} × ${i.quantity} <strong>${money(i.quantity*i.unit_price_cents)}</strong></p>`).join('')}<p>Total <strong>${money(o.total_cents)}</strong></p>${o.status==='pending'?`<p class="muted">Reservation expires ${esc(date(o.expires_at))}.</p>`:''}</div><div class="form-actions">${o.status==='pending'?'<button type="submit" class="secondary">Cancel order</button>':isStaff()&&['paid','shipped'].includes(o.status)?`<button type="submit" class="primary">Mark ${o.status==='paid'?'shipped':'completed'}</button>`:''}</div>`,()=>api('/orders/'+id+(o.status==='pending'?'/cancel':'/status'),{method:'POST',body:JSON.stringify(o.status==='pending'?{}:{status:o.status==='paid'?'shipped':'completed'})}));
}
document.addEventListener('click',event=>{ const el=event.target.closest('button');if(!el)return;if(el.dataset.view) navigate(el.dataset.view);if(el.dataset.stock) stock(el.dataset.stock).catch(e=>notify(e.message,true));if(el.dataset.order) details(el.dataset.order).catch(e=>notify(e.message,true)); });
if(session) start().catch(()=>signOut());
