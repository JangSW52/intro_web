import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, validName, contentPath, validateContent, readIndex, changeIndex, mutate, list } from './admin.mjs';
const revision='a'.repeat(40), next='b'.repeat(40);
const post='---\ntitle: 새 글\ndate: 2026-12-29\n---\n\n내용\n';
test('paths allow existing Unicode filenames and reject traversal, index, and code',()=>{
 assert.equal(contentPath('spec','06_CSG_AI&IOT_대회.md'),'data/specs/06_CSG_AI&IOT_대회.md');
 for(const name of ['../index.md','index.md','x/y.md','x.js','%2f.md','.x.md'])assert.equal(validName(name),false);
 assert.throws(()=>contentPath('cv','other.md'));
 assert.throws(()=>contentPath('unknown','hello.md'));
});
test('index changes preserve other entries and encoding',()=>{
 const text='- [기존](old.md)\n- [수상](06_CSG_AI&IOT_%EB%8C%80%ED%9A%8C.md)\n';
 const changed=changeIndex(text,'new.md','새 글');
 assert.deepEqual(readIndex(changed).map(e=>e.name),['new.md','old.md','06_CSG_AI&IOT_대회.md']);
 assert.equal(readIndex(changeIndex(changed,'old.md','변경'))[1].title,'변경');
 assert.equal(readIndex(changeIndex(changed,'old.md',null)).length,2);
});
test('frontmatter constraints',()=>{
 assert.equal(validateContent('post',post).title,'새 글');
 assert.throws(()=>validateContent('post','no frontmatter'));
 assert.throws(()=>validateContent('post',post.replace('새 글','[broken]')));
 assert.throws(()=>validateContent('spec',post));
});
function fake() {
 const calls=[];
 const paths=new Map([['data/posts/index.md','idx'],['data/specs/index.md','specidx'],['data/specs/old.md','ko'],['data/specs/en/old.md','en']]);
 const blobs={idx:'- [기존](old.md)\n',specidx:'- [수상](old.md)\n'};
 const api=async(path,method='GET',body)=>{
  calls.push({path,method,body});
  if(path.startsWith('/git/blobs/')){const val=blobs[path.split('/').pop()];return{encoding:'base64',content:Buffer.from(val).toString('base64'),size:Buffer.byteLength(val)};}
  if(path==='/git/trees')return{sha:'tree2'};
  if(path==='/git/commits')return{sha:next};
  if(path==='/git/refs/heads/main')return{};
  throw Error(path);
 };
 return{api,calls,snap:{head:revision,tree:'tree1',paths}};
}
test('create post and index atomically, use non-force push',async()=>{
 const {api,calls,snap}=fake();
 const result=await mutate(api,snap,{kind:'post',name:'new.md',action:'save',revision,content:post});
 assert.equal(result.revision,next);
 const entries=calls.find(c=>c.path==='/git/trees').body.tree;
 assert.deepEqual(entries.map(e=>e.path),['data/posts/new.md','data/posts/index.md']);
 assert.equal(readIndex(entries[1].content)[0].name,'new.md');
 assert.equal(calls.at(-1).body.force,false);
 assert.deepEqual(calls.find(c=>c.path==='/git/commits').body.parents,[revision]);
});
test('delete Korean award also deletes its translation and updates index',async()=>{
 const {api,calls,snap}=fake();
 await mutate(api,snap,{kind:'spec',name:'old.md',action:'delete',revision});
 const entries=calls.find(c=>c.path==='/git/trees').body.tree;
 assert.equal(entries.find(e=>e.path==='data/specs/en/old.md').sha,null);
 assert.equal(entries.find(e=>e.path==='data/specs/old.md').sha,null);
 assert.equal(readIndex(entries.find(e=>e.path.endsWith('index.md')).content).length,0);
});
test('CV file cannot be deleted; stale revision cannot commit; orphan translations denied',async()=>{
 const {api,calls,snap}=fake();
 await assert.rejects(mutate(api,snap,{kind:'post',name:'new.md',action:'save',revision:next,content:post}),{status:409});
 await assert.rejects(mutate(api,snap,{kind:'cv',name:'ko.md',action:'delete',revision}),{status:400});
 await assert.rejects(mutate(api,snap,{kind:'translation',name:'missing.md',action:'save',revision,content:post}),{status:400});
 assert.equal(calls.length,0);
});
test('list reports existing translation',async()=>{
 const {api,snap}=fake();
 const result=await list(api,snap);
 assert.equal(result.specs[0].translation,true);
});
test('About can be read in both languages and saved without changing a post/spec index',async()=>{
 const {api,calls,snap}=fake();
 snap.paths.set('data/about/ko.md','about-ko');
 assert.equal(contentPath('about','ko.md'),'data/about/ko.md');
 assert.equal(contentPath('about','en.md'),'data/about/en.md');
 assert.throws(()=>contentPath('about','other.md'));
 const content='---\nname: 장석우\nrole: BUILDER · DEVELOPER\nheadline: 안녕하세요!\n---\n\n소개';
 assert.equal(validateContent('about',content).headline,'안녕하세요!');
 assert.throws(()=>validateContent('about',post));
 await assert.rejects(mutate(api,snap,{kind:'about',name:'ko.md',action:'delete',revision}),{status:400});
 await mutate(api,snap,{kind:'about',name:'ko.md',action:'save',revision,content});
 const entries=calls.find(c=>c.path==='/git/trees').body.tree;
 assert.deepEqual(entries,[{path:'data/about/ko.md',mode:'100644',type:'blob',content}]);
 assert.deepEqual((await list(api,snap)).about.map(x=>x.name),['ko.md','en.md']);
});
test('edit and delete existing blog posts keep the index consistent',async()=>{
 const {api,calls,snap}=fake();
 snap.paths.set('data/posts/old.md','old');
 await mutate(api,snap,{kind:'post',name:'old.md',action:'save',revision,content:post});
 let entries=calls.find(c=>c.path==='/git/trees').body.tree;
 assert.deepEqual(readIndex(entries[1].content),[{name:'old.md',title:'새 글'}]);
 calls.length=0;
 await mutate(api,snap,{kind:'post',name:'old.md',action:'delete',revision});
 entries=calls.find(c=>c.path==='/git/trees').body.tree;
 assert.equal(entries[0].sha,null);
 assert.equal(readIndex(entries[1].content).length,0);
});
