type Result = {status:number;json:string};
type Request = {method:string;path:string;body?:unknown};
type Host = {postMessage:(message:Request)=>Promise<Result>};
const host = (globalThis as unknown as {webkit?:{messageHandlers?:{glassbot?:Host}}}).webkit?.messageHandlers?.glassbot;
export const isPhone = Boolean(host);
export const phoneSection = (globalThis as unknown as {glassbotSection?:string}).glassbotSection;
export async function phoneRequest(method:string,path:string,body?:unknown):Promise<Result> {
  return host!.postMessage(JSON.parse(JSON.stringify({method,path,body})));
}
