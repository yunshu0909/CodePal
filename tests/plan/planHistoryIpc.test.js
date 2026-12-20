/* @vitest-environment node */
/** New Plan history / price IPC boundaries. @module tests/planHistoryIpc */
import {it,expect,vi} from 'vitest'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const {registerPlanHandlers,isReservedPlanKey}=require('../../electron/ipc/registerPlanHandlers')
const setup=()=>{const handlers={};const service={read:vi.fn(),save:vi.fn(),act:vi.fn(),query:vi.fn(),setCyclePrice:vi.fn(async()=>({plan:{version:4}})),refreshPrice:vi.fn(async()=>({found:true})),setLocalPrice:vi.fn(async()=>({})),clearLocalPrice:vi.fn(async()=>({}))};registerPlanHandlers({ipcMain:{handle:(name,fn)=>{handlers[name]=fn}},service});return{call:(name,p)=>handlers[name](null,p),service}}
const prices={input:1,output:2,cacheRead:0,cacheWrite:0.5}

it('TC-017 new channels validate input strictly and map failures to stable codes',async()=>{
 const {call,service}=setup()
 expect(await call('plan-cycle-price',{planId:'codex',cycleId:'2026-08-13:2026-09-13:e',price:200,operationId:'op',expectedVersion:3})).toEqual({success:true,data:{plan:{version:4}}})
 expect(service.setCyclePrice).toHaveBeenCalledWith('codex','2026-08-13:2026-09-13:e',200,'op',{expectedVersion:3})
 for(const bad of [{planId:'codex',cycleId:'x',price:0,operationId:'op'},{planId:'dsh',cycleId:'x',price:1,operationId:'op'},{planId:'codex',cycleId:'',price:1,operationId:'op'},{planId:'codex',cycleId:'x',price:1,operationId:'op',extra:1}])expect(await call('plan-cycle-price',bad)).toEqual({success:false,error:'INVALID_INPUT'})
 service.setCyclePrice.mockRejectedValueOnce(Error('PLAN_CONFLICT'));expect((await call('plan-cycle-price',{planId:'codex',cycleId:'x',price:1,operationId:'op2'})).error).toBe('PLAN_CONFLICT')
 service.setCyclePrice.mockRejectedValueOnce(Error('EIO'));expect((await call('plan-cycle-price',{planId:'codex',cycleId:'x',price:1,operationId:'op3'})).error).toBe('PLAN_CYCLE_PRICE_FAILED')
 expect(await call('plan-price-refresh',{model:'gpt-5-6-nova'})).toEqual({success:true,data:{found:true}})
 service.refreshPrice.mockRejectedValueOnce(Error('offline'));expect(await call('plan-price-refresh',{model:'gpt-5-6-nova'})).toEqual({success:false,error:'PLAN_PRICE_REFRESH_FAILED'})
 expect((await call('plan-price-set-local',{model:'gpt-5-6-nova',...prices})).success).toBe(true);expect(service.setLocalPrice).toHaveBeenCalledWith('gpt-5-6-nova',prices)
 for(const bad of [{model:'',...prices},{model:'m',...prices,input:-1},{model:'m',...prices,output:NaN},{model:'m',input:1,output:1,cacheRead:1},{model:'x'.repeat(201),...prices}])expect(await call('plan-price-set-local',bad)).toEqual({success:false,error:'INVALID_INPUT'})
 service.setLocalPrice.mockRejectedValueOnce(Error('EIO'));expect((await call('plan-price-set-local',{model:'m',...prices})).error).toBe('PLAN_PRICE_SAVE_FAILED')
 expect((await call('plan-price-clear-local',{model:'gpt-5-6-nova'})).success).toBe(true);expect(await call('plan-price-clear-local',{model:''})).toEqual({success:false,error:'INVALID_INPUT'})
 expect(isReservedPlanKey('planPriceOverridesV1')).toBe(true);expect(isReservedPlanKey('planPriceOverridesV1.gpt-7')).toBe(true)
})

it('D2 plan-history 入参校验严格，出错返回稳定错误码不透传异常文字',async()=>{
 const handlers={}
 const service={read:vi.fn(),save:vi.fn(),act:vi.fn(),query:vi.fn(),history:vi.fn(async()=>({planId:'claude',cycles:[]}))}
 registerPlanHandlers({ipcMain:{handle:(name,fn)=>{handlers[name]=fn}},service})
 const call=(name,p)=>handlers[name](null,p)
 expect(await call('plan-history',{planId:'claude'})).toEqual({success:true,data:{planId:'claude',cycles:[]}})
 expect(service.history).toHaveBeenCalledWith('claude')
 for(const bad of [undefined,{}, {planId:'dsh'}, {planId:123}, {planId:'claude',path:'/fake/path'}, {planId:'p-missing01',extra:1}, {planId:'claude',cycleId:'x'}])expect(await call('plan-history',bad)).toEqual({success:false,error:'INVALID_INPUT'})
 service.history.mockRejectedValueOnce(Error('token_redacted'))
 expect(await call('plan-history',{planId:'claude'})).toEqual({success:false,error:'PLAN_HISTORY_FAILED'})
})

it('D2 plan-catalog-payg 入参校验严格，返回清单，出错返回稳定错误码',async()=>{
 const handlers={}
 const catalog={list:vi.fn(()=>({schemaVersion:1,plans:[]})),templates:vi.fn(()=>[]),setPayg:vi.fn(async()=>({schemaVersion:1,plans:[],payg:[{source:'dsh'}]}))}
 registerPlanHandlers({ipcMain:{handle:(name,fn)=>{handlers[name]=fn}},service:{catalog}})
 const call=(name,p)=>handlers[name](null,p)
 expect(await call('plan-catalog-payg',{source:'dsh',provider:'deepseek-official',payg:true})).toEqual({success:true,data:{schemaVersion:1,plans:[],payg:[{source:'dsh'}]}})
 expect(catalog.setPayg).toHaveBeenCalledWith('dsh','deepseek-official',true)
 expect(await call('plan-catalog-payg',{source:'dsh',payg:false})).toMatchObject({success:true})
 expect(catalog.setPayg).toHaveBeenLastCalledWith('dsh',undefined,false)
 for(const bad of [undefined,{}, {source:'dsh'}, {source:'dsh',payg:'yes'}, {source:'dsh',payg:true,extra:1}, {source:123,payg:true}, {source:'dsh',provider:123,payg:true}, {payg:true}])expect(await call('plan-catalog-payg',bad)).toEqual({success:false,error:'INVALID_INPUT'})
 catalog.setPayg.mockRejectedValueOnce(Error('secret fixture value'))
 expect(await call('plan-catalog-payg',{source:'dsh',payg:true})).toEqual({success:false,error:'PLAN_CATALOG_PAYG_FAILED'})
})


it('1-6 plan-catalog-payg 超长 provider 不截断，整次拒绝且清单不变',async()=>{
 const {createPlanCatalogService}=require('../../electron/services/plan/planCatalogService')
 const data=new Map()
 const store={get:k=>structuredClone(data.get(k)),set:async(k,v)=>data.set(k,structuredClone(v))}
 const catalog=createPlanCatalogService({store})
 const handlers={}
 registerPlanHandlers({ipcMain:{handle:(n,f)=>{handlers[n]=f}},service:{catalog}})
 const call=(name,p)=>handlers[name](null,p)
 const long64='a'.repeat(64)
 expect(await call('plan-catalog-payg',{source:'dsh',provider:long64,payg:true})).toMatchObject({success:true})
 expect(await call('plan-catalog-payg',{source:'dsh',provider:long64+'!',payg:false})).toEqual({success:false,error:'PLAN_CATALOG_PAYG_FAILED'})
 expect(await call('plan-catalog-payg',{source:'dsh',provider:long64+'!',payg:true})).toEqual({success:false,error:'PLAN_CATALOG_PAYG_FAILED'})
 expect(catalog.list().payg).toEqual([{source:'dsh',provider:long64}])
})
