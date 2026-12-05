import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
const ID=/^[A-Za-z0-9_-]{1,64}$/, HASH=/^[a-f0-9]{64}$/i;
const ARTIFACTS=[['postgres_archive','postgres_sha256'],['private_photo_archive','private_photo_sha256'],['private_voice_intro_archive','private_voice_intro_sha256'],['identity_l3_archive','identity_l3_sha256'],['privacy_ledger_archive','privacy_ledger_sha256']];
const digest=b=>createHash('sha256').update(b).digest('hex');
async function syncBackupRoot(root){const handle=await open(root,'r');try{await handle.sync();}finally{await handle.close();}}
async function readRegular(file,maxBytes=1048576){const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>maxBytes)throw Error('backup_bundle_file_not_regular_or_too_large');return readFile(file);}
async function hashRegular(file){const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error('backup_bundle_file_not_regular');const h=createHash('sha256');for await(const chunk of createReadStream(file))h.update(chunk);return h.digest('hex');}
async function collectBundleEntries(dir,root=dir,entries=new Set()){
 for(const name of await readdir(dir)){
  const file=path.join(dir,name),info=await lstat(file);
  const relative=path.relative(root,file).split(path.sep).join('/');
  if(info.isSymbolicLink())throw Error('backup_bundle_symlink_entry');
  if(info.isDirectory()){
   entries.add(relative+'/');
   await collectBundleEntries(file,root,entries);
  }else if(!info.isFile())throw Error('backup_bundle_entry_not_regular');
  else if(info.nlink!==1)throw Error('backup_bundle_hardlinked_file');
  else entries.add(relative);
 }
 return entries;
}
async function verifyBundle(dir,name,secret){
 const actualEntries=await collectBundleEntries(dir);
 const manifest=await readRegular(path.join(dir,'manifest.txt'),1048576), sig=await readRegular(path.join(dir,'manifest.hmac'),128), sums=await readRegular(path.join(dir,'manifest.sha256'),4096);
 const map=new Map();for(const line of sums.toString().trimEnd().split('\n')){const m=line.match(/^([a-f0-9]{64})  (manifest\.txt|manifest\.hmac)$/i);if(!m||map.has(m[2]))throw Error('manifest_checksum_invalid');map.set(m[2],m[1].toLowerCase());}
 if(map.size!==2||map.get('manifest.txt')!==digest(manifest)||map.get('manifest.hmac')!==digest(sig))throw Error('manifest_checksum_mismatch');
 const expected=createHmac('sha256',secret).update(manifest).digest('hex'), actual=sig.toString().trim();
 if(!HASH.test(actual)||!timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(actual,'hex')))throw Error('manifest_hmac_invalid');
 const text=manifest.toString();if(!text.endsWith('\n'))throw Error('manifest_malformed');
 const fields=new Map();for(const line of text.trimEnd().split('\n')){const i=line.indexOf('=');if(i<1||fields.has(line.slice(0,i)))throw Error('manifest_malformed');fields.set(line.slice(0,i),line.slice(i+1));}
 const format=fields.get('format');
 if(!['vow-backup-bundle-v4','vow-backup-bundle-v5'].includes(format)||fields.get('snapshot_id')!==name||fields.get('snapshot_consistency')!=='writer_quiesced')throw Error('manifest_identity_invalid');
 if(format==='vow-backup-bundle-v5'){
  const snapshotSequence=fields.get('privacy_ledger_snapshot_sequence'),ledgerWatermark=fields.get('privacy_ledger_watermark'),eventCount=fields.get('privacy_ledger_event_count');
  if(!/^(0|[1-9][0-9]*)$/.test(snapshotSequence||'')||! /^(0|[1-9][0-9]*)$/.test(ledgerWatermark||'')||
     eventCount!==ledgerWatermark||BigInt(snapshotSequence)>BigInt(ledgerWatermark))throw Error('manifest_ledger_snapshot_sequence_invalid');
 }
 const expectedEntries=new Set(['manifest.txt','manifest.hmac','manifest.sha256']),artifactPaths=new Set();
 for(const [fk,hk] of ARTIFACTS){const rel=fields.get(fk),want=fields.get(hk);if(!rel||rel.includes('\\\\')||path.isAbsolute(rel)||rel.split('/').some(x=>!x||x==='.'||x==='..')||!HASH.test(want||''))throw Error('artifact_manifest_invalid');
  if(artifactPaths.has(rel))throw Error('artifact_manifest_duplicate_path');
  artifactPaths.add(rel);
  const segments=rel.split('/');
  for(let i=1;i<segments.length;i++)expectedEntries.add(segments.slice(0,i).join('/')+'/');
  expectedEntries.add(rel);
  expectedEntries.add(rel+'.sha256');
  const file=path.resolve(dir,rel);if(!file.startsWith(dir+path.sep))throw Error('artifact_path_invalid');const parent=await lstat(path.dirname(file));if(!parent.isDirectory()||parent.isSymbolicLink())throw Error('artifact_parent_invalid');
  const actualHash=await hashRegular(file);if(actualHash!==want.toLowerCase())throw Error('artifact_digest_mismatch');
  const side=(await readRegular(file+'.sha256',4096)).toString().trim().match(/^([a-f0-9]{64})  ([^/\\]+)$/i);if(!side||side[1].toLowerCase()!==actualHash||side[2]!==path.basename(file))throw Error('artifact_sidecar_invalid');
 }
 if(actualEntries.size!==expectedEntries.size||[...actualEntries].some(entry=>!expectedEntries.has(entry)))throw Error('backup_bundle_unexpected_entry');
}
export async function expireCompletedBackupBundles({backupRoot,retentionDays=30,manifestSecret,currentSnapshotId=null,now=Date.now(),syncDirectory=syncBackupRoot}){
 if(typeof backupRoot!=='string'||!backupRoot||!Number.isSafeInteger(retentionDays)||retentionDays<1||typeof manifestSecret!=='string'||manifestSecret.length<32||!Number.isFinite(now)||(currentSnapshotId!==null&&!ID.test(currentSnapshotId)))throw TypeError('backup_bundle_retention_input_invalid');
 const root=path.resolve(backupRoot),ri=await lstat(root);if(!ri.isDirectory()||ri.isSymbolicLink())throw Error('backup_bundle_retention_root_invalid');
 const cutoff=now-retentionDays*86400000,result={examined:0,deleted:0,preservedRecent:0,preservedCurrent:0,preservedInvalid:0,invalidReasons:{}};
 for(const name of await readdir(root)){if(name===currentSnapshotId){result.preservedCurrent++;continue;}if(!ID.test(name))continue;const dir=path.join(root,name),info=await lstat(dir);if(!info.isDirectory()||info.isSymbolicLink())continue;result.examined++;if(info.mtimeMs>=cutoff){result.preservedRecent++;continue;}try{await verifyBundle(dir,name,manifestSecret);}catch(error){result.preservedInvalid++;const reason=String(error?.message||'backup_bundle_verification_failed');result.invalidReasons[reason]=(result.invalidReasons[reason]||0)+1;continue;}await rm(dir,{recursive:true,force:false});result.deleted++;}
 if(result.deleted)await syncDirectory(root);
 return result;
}
async function main(){const r=await expireCompletedBackupBundles({backupRoot:process.argv[2],currentSnapshotId:process.argv[3]||null,retentionDays:Number(process.env.BACKUP_BUNDLE_RETENTION_DAYS||'30'),manifestSecret:process.env.BACKUP_MANIFEST_HMAC_SECRET});process.stdout.write(JSON.stringify(r)+'\n');if(r.preservedInvalid)process.exitCode=2;}
if(process.argv[1]&&import.meta.url===new URL(`file://${process.argv[1]}`).href)main().catch(e=>{process.stderr.write((e.message||'backup_bundle_retention_failed')+'\n');process.exitCode=1;});
