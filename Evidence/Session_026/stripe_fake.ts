const db=new Map<string,any>(); 
export default class Stripe { constructor(..._a:any[]){}
 checkout={sessions:{
  create:async(p:any)=>{const id='cs_test_'+crypto.randomUUID();const s={id,status:'open',url:'https://checkout.stripe.com/fake-stripe?id='+id,params:p};db.set(id,s);Deno.writeTextFileSync('/tmp/last_session.json',JSON.stringify(p,null,1));return s;},
  retrieve:async(id:string)=>db.get(id)??{id,status:'expired'}, expire:async(id:string)=>{const s=db.get(id)??{id};s.status='expired';return s;}}}
}
export namespace Stripe { export type Checkout=any }
