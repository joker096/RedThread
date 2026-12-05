import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {link,mkdir,mkdtemp,readFile,readdir,rm,symlink,utimes,writeFile} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {expireCompletedBackupBundles} from './expire-backup-bundles.mjs';
const secret='backup-bundle-retention-test-secret-32-bytes-minimum',hash=b=>createHash('sha256').update(b).digest('hex');
async function fixture(root,id,{old=false,corrupt=false,incomplete=false,format='vow-backup-bundle-v5',snapshotSequence='1'}={}){const dir=path.join(root,id);await mkdir(dir,{mode:0o700});if(incomplete){if(old){const t=new Date(Date.now()-45*86400000);await utimes(dir,t,t);}return;}
 const items=[['postgres_archive','postgres_sha256','postgres/db.age'],['private_photo_archive','private_photo_sha256','private-photo/photo.age'],['private_voice_intro_archive','private_voice_intro_sha256','private-voice-intro/voice.age'],['identity_l3_archive','identity_l3_sha256','identity-l3/l3.age'],['privacy_ledger_archive','privacy_ledger_sha256','privacy-ledger/ledger.age']],fields=[`format=${format}`,`snapshot_id=${id}`,'snapshot_consistency=writer_quiesced'];
 for(const [fk,hk,rel] of items){const file=path.join(dir,rel);await mkdir(path.dirname(file),{recursive:true});const bytes=Buffer.from(id+fk);await writeFile(file,bytes);const d=hash(bytes);await writeFile(file+'.sha256',`${d}  ${path.basename(file)}\n`);fields.push(`${fk}=${rel}`,`${hk}=${d}`);}
 if(format==='vow-backup-bundle-v5')fields.push('privacy_ledger_watermark=1','privacy_ledger_event_count=1',`privacy_ledger_snapshot_sequence=${snapshotSequence}`);
 const manifest=Buffer.from(fields.join('\n')+'\n'),sig=Buffer.from((corrupt?'0'.repeat(64):createHmac('sha256',secret).update(manifest).digest('hex'))+'\n');await writeFile(path.join(dir,'manifest.txt'),manifest);await writeFile(path.join(dir,'manifest.hmac'),sig);await writeFile(path.join(dir,'manifest.sha256'),`${hash(manifest)}  manifest.txt\n${hash(sig)}  manifest.hmac\n`);if(old){const t=new Date(Date.now()-45*86400000);await utimes(dir,t,t);}}
test('expires only old authenticated complete bundles; preserves recent, current, incomplete and corrupt',async()=>{const root=await mkdtemp(path.join(os.tmpdir(),'vow-retention-'));try{await fixture(root,'old_complete',{old:true});await fixture(root,'recent_complete');await fixture(root,'old_incomplete',{old:true,incomplete:true});await fixture(root,'old_corrupt',{old:true,corrupt:true});await fixture(root,'old_current',{old:true});let synced=false;const r=await expireCompletedBackupBundles({backupRoot:root,retentionDays:30,manifestSecret:secret,currentSnapshotId:'old_current',syncDirectory:async directory=>{assert.equal(directory,root);synced=true;}});assert.equal(synced,true);assert.equal(r.examined,4);assert.equal(r.deleted,1,JSON.stringify(r));assert.equal(r.preservedRecent,1);assert.equal(r.preservedCurrent,1);assert.equal(r.preservedInvalid,2);assert.equal(Object.values(r.invalidReasons).reduce((sum,count)=>sum+count,0),2);await assert.rejects(readFile(path.join(root,'old_complete')));await readFile(path.join(root,'recent_complete','manifest.txt'));await readdir(path.join(root,'old_incomplete'));await readFile(path.join(root,'old_corrupt','manifest.txt'));await readFile(path.join(root,'old_current','manifest.txt'));}finally{await rm(root,{recursive:true,force:true});}});
test('rejects symlinked backup root and invalid retention',async()=>{const root=await mkdtemp(path.join(os.tmpdir(),'vow-retention-')),target=path.join(root,'target'),link=path.join(root,'link');await mkdir(target);try{await symlink(target,link);await assert.rejects(expireCompletedBackupBundles({backupRoot:link,retentionDays:30,manifestSecret:secret}),/backup_bundle_retention_root_invalid/);await assert.rejects(expireCompletedBackupBundles({backupRoot:target,retentionDays:0,manifestSecret:secret}),/backup_bundle_retention_input_invalid/);}finally{await rm(root,{recursive:true,force:true});}});

test('preserves an otherwise valid old backup bundle when any artifact is hardlinked',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'vow-retention-hardlink-'));
 try{
  await fixture(root,'old_hardlinked',{old:true});
  const artifact=path.join(root,'old_hardlinked','postgres','db.age');
  const alias=path.join(root,'outside-backup-alias.age');
  await link(artifact,alias);
  const result=await expireCompletedBackupBundles({backupRoot:root,retentionDays:30,manifestSecret:secret});
  assert.equal(result.deleted,0);
  assert.equal(result.preservedInvalid,1);
  assert.equal(result.invalidReasons.backup_bundle_hardlinked_file,1);
  await readFile(artifact);
  await readFile(alias);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('preserves an authenticated old bundle containing unmanifested files',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'vow-retention-extra-entry-'));
 try{
  await fixture(root,'old_with_extra',{old:true});
  const extra=path.join(root,'old_with_extra','private-photo','unmanifested-sensitive-data.bin');
  await writeFile(extra,'must not be recursively deleted');
  const result=await expireCompletedBackupBundles({backupRoot:root,retentionDays:30,manifestSecret:secret});
  assert.equal(result.deleted,0);
  assert.equal(result.preservedInvalid,1);
  assert.equal(result.invalidReasons.backup_bundle_unexpected_entry,1);
  assert.equal(await readFile(extra,'utf8'),'must not be recursively deleted');
 }finally{await rm(root,{recursive:true,force:true});}
});

test('backup retention takes an exclusive lease and restore holds a shared lease before validation',async()=>{
 const [backup,restore]=await Promise.all([
  readFile(new URL('./backup-bundle.sh',import.meta.url),'utf8'),
  readFile(new URL('./restore-bundle.sh',import.meta.url),'utf8')
 ]);
 const backupLock=backup.indexOf('flock -x "$RETENTION_LOCK" env');
 const restoreLock=restore.indexOf('flock -s 8');
 const restoreManifest=restore.indexOf('sha256sum --check --status manifest.sha256');
 assert.ok(backupLock>backup.indexOf('complete=1'));
 assert.ok(restoreLock>restore.indexOf('BUNDLE_DIR="$(cd -- "$BACKUP_BUNDLE_DIR" && pwd -P)"'));
 assert.ok(restoreLock<restoreManifest);
 assert.match(backup,/RETENTION_LOCK="\$BACKUP_ROOT\/\.bundle-retention\.lock"/);
 assert.match(restore,/RETENTION_LOCK="\$\(dirname -- "\$BUNDLE_DIR"\)\/\.bundle-retention\.lock"/);
});

test('real flock processes mutually exclude retention and restore on the shared lock inode',async()=>{
 const {spawn,spawnSync}=await import('node:child_process');
 const {stat}=await import('node:fs/promises');
 const {setTimeout:delay}=await import('node:timers/promises');
 const root=await mkdtemp(path.join(os.tmpdir(),'vow-retention-flock-'));
 let holder;
 try{
  const bundle=path.join(root,'snapshot-1');
  await mkdir(bundle);
  const backupLock=path.join(root,'.bundle-retention.lock');
  const restoreLock=path.join(path.dirname(bundle),'.bundle-retention.lock');
  await writeFile(backupLock,'');
  const [backupStat,restoreStat]=await Promise.all([stat(backupLock),stat(restoreLock)]);
  assert.equal(backupLock,restoreLock);
  assert.equal(backupStat.dev,restoreStat.dev);
  assert.equal(backupStat.ino,restoreStat.ino);

  async function hold(mode){
   const marker=path.join(root,`ready-${mode}`);
   holder=spawn('flock',[mode,backupLock,'-c',`touch '${marker}'; sleep 0.5`],{stdio:'ignore'});
   let ready=false;
   for(let attempt=0;attempt<100;attempt++){
    try{await readFile(marker);ready=true;break;}catch{}
    if(holder.exitCode!==null)break;
    await delay(10);
   }
   assert.equal(ready,true,`flock ${mode} holder did not acquire its lock`);
   return marker;
  }
  const sharedMarker=await hold('-s');
  const exclusiveWhileShared=spawnSync('flock',['-n','-x',restoreLock,'-c','true'],{encoding:'utf8'});
  assert.equal(exclusiveWhileShared.status,1,exclusiveWhileShared.stderr);
  await new Promise((resolve,reject)=>{const finish=code=>code===0?resolve():reject(new Error(`shared flock exited ${code}`));if(holder.exitCode!==null)finish(holder.exitCode);else holder.once('exit',finish);});
  holder=null;
  const exclusiveMarker=await hold('-x');
  const sharedWhileExclusive=spawnSync('flock',['-n','-s',backupLock,'-c','true'],{encoding:'utf8'});
  assert.equal(sharedWhileExclusive.status,1,sharedWhileExclusive.stderr);
  await new Promise((resolve,reject)=>{const finish=code=>code===0?resolve():reject(new Error(`exclusive flock exited ${code}`));if(holder.exitCode!==null)finish(holder.exitCode);else holder.once('exit',finish);});
  holder=null;
  assert.ok(sharedMarker.endsWith('ready--s'));
  assert.ok(exclusiveMarker.endsWith('ready--x'));
  const sharedAfterRelease=spawnSync('flock',['-n','-s',backupLock,'-c','true'],{encoding:'utf8'});
  const exclusiveAfterRelease=spawnSync('flock',['-n','-x',restoreLock,'-c','true'],{encoding:'utf8'});
  assert.equal(sharedAfterRelease.status,0,sharedAfterRelease.stderr);
  assert.equal(exclusiveAfterRelease.status,0,exclusiveAfterRelease.stderr);
 }finally{
  if(holder&&holder.exitCode===null){holder.kill('SIGTERM');await new Promise(resolve=>holder.once('exit',resolve));}
  await rm(root,{recursive:true,force:true});
 }
});


test('preserves v5 bundles whose snapshot Ledger sequence exceeds the exported watermark',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'vow-retention-ledger-boundary-'));
 try{
  await fixture(root,'old_bad_boundary',{old:true,snapshotSequence:'2'});
  const result=await expireCompletedBackupBundles({backupRoot:root,retentionDays:30,manifestSecret:secret});
  assert.equal(result.deleted,0);
  assert.equal(result.preservedInvalid,1);
  assert.equal(result.invalidReasons.manifest_ledger_snapshot_sequence_invalid,1);
  await readFile(path.join(root,'old_bad_boundary','manifest.txt'));
 }finally{await rm(root,{recursive:true,force:true});}
});

test('continues to recognize authenticated v4 bundles as legacy retention artifacts',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'vow-retention-v4-'));
 try{
  await fixture(root,'old_v4',{old:true,format:'vow-backup-bundle-v4'});
  const result=await expireCompletedBackupBundles({backupRoot:root,retentionDays:30,manifestSecret:secret});
  assert.equal(result.deleted,1);
  assert.equal(result.preservedInvalid,0);
 }finally{await rm(root,{recursive:true,force:true});}
});
