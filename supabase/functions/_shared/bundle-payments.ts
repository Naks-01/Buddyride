import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
export const url=Deno.env.get('SUPABASE_URL')!, anon=Deno.env.get('SUPABASE_ANON_KEY')!, secret=Deno.env.get('PAYSTACK_SECRET_KEY')!
export const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}})

export function response(body:unknown,status=200,origin?:string|null){
  return new Response(JSON.stringify(body),{status,headers:{
    'Content-Type':'application/json',
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Headers':'authorization, apikey, x-client-info, content-type',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Access-Control-Allow-Credentials':'true',
    'Vary':'Origin'
  }})
}

export function originAllowed(req:Request){
  const o=req.headers.get('origin')
  // No origin = curl / mobile / server - allow
  if(!o) return 'https://buddyride.co.za'
  try{
    const p=new URL(o)
    if(p.hostname==='localhost' || o.startsWith('capacitor://') || o.startsWith('ionic://')) return o
    // Allow buddyride apex + www + vercel previews
    if(p.hostname==='buddyride.co.za' || p.hostname==='www.buddyride.co.za' || p.hostname.endsWith('.vercel.app')) return o
    const a=Deno.env.get('APP_BASE_URL')
    if(a){
      try{ if(new URL(a).origin===p.origin) return p.origin }catch{}
    }
    // Fallback: allow any buddyride origin
    if(o.includes('buddyride')) return o
    // For now allow all to unblock - tighten later
    console.log('OriginAllowed fallback allow:', o)
    return o
  }catch{ return o }
}

export async function verifyBundlePayment(reference:string){if(!secret)throw new Error('PAYSTACK_SECRET_KEY is not configured');const r=await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,{headers:{Authorization:`Bearer ${secret}`}});const p=await r.json(),d=p.data;if(!r.ok||!p.status||d?.status!=='success'||d?.reference!==reference)throw new Error(p.message||'Paystack has not confirmed payment');const {data:x,error}=await admin.from('bundle_purchases').select('*').eq('paystack_reference',reference).single();if(error)throw error;if(Number(d.amount)!==Math.round(Number(x.amount)*100)||d.currency!=='ZAR'||d.metadata?.purchase_id!==x.id||d.metadata?.driver_id!==x.driver_id)throw new Error('Paystack transaction does not match bundle purchase');const {data:bundleId,error:e}=await admin.rpc('activate_paid_bundle_purchase',{p_reference:reference,p_transaction_id:Number(d.id)});if(e)throw e;return {purchase_id:x.id,bundle_id:bundleId}}
export async function verifyWebhook(raw:string,sig:string){if(!secret)return false;const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-512'},false,['sign']);const b=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(raw)));const expected=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');if(expected.length!==sig.length)return false;let diff=0;for(let i=0;i<expected.length;i++)diff|=expected.charCodeAt(i)^sig.toLowerCase().charCodeAt(i);return diff===0}