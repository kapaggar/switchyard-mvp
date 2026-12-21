"""Offline contract and decision checks. No network, model, server or database is used."""
from pathlib import Path
from copy import deepcopy
import json, re, csv
import yaml
from jsonschema import Draft202012Validator
root=Path(__file__).resolve().parents[1]
def read(p):
    return json.loads((root/p).read_text())
schemas={}
for name in ('build','workflow','classification','notice'):
    data=read('workflows/'+name+'.schema.json')
    Draft202012Validator.check_schema(data)
    schemas[name]=Draft202012Validator(data)
def require(x,reason):
    if not x: raise ValueError(reason)
def compile_plan(plan):
    require(schemas['workflow'].is_valid(plan),'schema')
    nodes=plan['steps']
    ops=[x['op'] for x in nodes]
    require(ops[:2]==['validate','select'] and ops[-1]=='stop','boundaries')
    order=['validate','select','when','classify','tag','send','stop']
    require([order.index(op) for op in ops]==sorted(set(order.index(op) for op in ops)),'order or duplicate')
    require(len(set(x['id'] for x in nodes))==len(nodes),'duplicate id')
    scope=set(nodes[1]['fields'])
    failed=False
    for s in nodes:
        op=s['op']
        if op=='when':
            name=s['field']
            require(name in scope,'unbound condition')
            require(s['equals'] in schemas['build'].schema['properties'][name]['enum'],'invalid constant')
            failed=name=='kind' and s['equals']=='build.failed'
        elif op=='classify':
            require(set(s['inputs'])<=scope,'unbound model input')
            scope.add('label')
        elif op=='tag':
            require(s['source'] in scope,'unbound tag')
        elif op=='send':
            require(failed and {'kind','stage'}<=scope,'unguarded delivery')
    return nodes
def simulate(plan,body,mock):
    nodes=compile_plan(plan)
    result={'status':'succeeded','tag':None,'planned_notice':None}
    scope={}
    for s in nodes:
        op=s['op']
        if op=='validate' and not schemas['build'].is_valid(body):
            result['status']='invalid_input'
            break
        if op=='select':scope={k:body[k] for k in s['fields']}
        if op=='when' and scope[s['field']]!=s['equals']:
            result['status']='skipped'
            break
        if op=='classify':
            if not schemas['classification'].is_valid(mock):
                result['status']='succeeded_with_warning'
                scope['label']=s['fallback']
            else:scope['label']=mock['label']
        if op=='tag':result['tag']=scope[s['source']]
        if op=='send':
            projection={k:scope[k] for k in ['kind','stage']}
            schemas['notice'].validate(projection)
            result['planned_notice']=projection
        if op=='stop':break
    return result
plans={name:read('workflows/'+name+'.json') for name in ['triage','rules-only']}
cases=read('tests/cases.json')
require(read('workflows/event.json')==cases[0]['body'],'fixture drift')
for c in cases:
    got=simulate(plans[c['workflow']],c['body'],c['mock_model'])
    require(got==c['expected'],c['name'])
print(f"{len(schemas)} schemas valid, {len(plans)} plans compiled, {len(cases)} dry-run cases passed")
bad=[
 lambda n:n[2].update(field='label'),
 lambda n:n[2].update(equals='build.passed'),
 lambda n:n[5].update(destination='unknown'),
 lambda n:n[4].update(id=n[0]['id']),
 lambda n:n.pop(3),
 lambda n:n[1].update(fields=['kind']),
 lambda n:n[3].update(tool='unlisted'),
 lambda n:n.pop(),
 lambda n:n.insert(4,{'op':'classify','id':'again','profile':'build_triage_v1','inputs':['stage','signal'],'fallback':'unknown'}),
 lambda n:n[5].update(template='free_form'),
 lambda n:n[2].update(equals='invalid'),
 lambda n:n[3].update(inputs=['signal','stage','extra'])]
for f in bad:
    plan=deepcopy(plans['triage'])
    f(plan['steps'])
    try:compile_plan(plan)
    except ValueError:continue
    raise AssertionError('unsafe plan accepted')
print(f'{len(bad)} invalid plans rejected')
api=yaml.safe_load((root/'api/openapi.yaml').read_text())
require(api['openapi']=='3.1.1','version')
def check_refs(n):
    if isinstance(n,list):
        for z in n:check_refs(z)
    if isinstance(n,dict):
        if '$ref' in n:
            require(n['$ref'].startswith('#/'),'external ref')
            q=api
            for part in n['$ref'][2:].split('/'):q=q[part]
        for v in n.values():check_refs(v)
check_refs(api)
ids=set()
for path,actions in api['paths'].items():
    for method,a in actions.items():
        require(a['operationId'] not in ids,'duplicate operation')
        ids.add(a['operationId'])
        require(set(re.findall(r'{([^}]+)}',path))=={p['name'] for p in a.get('parameters',[]) if p['in']=='path'},'path params')
        require(any(k.startswith('2') for k in a['responses']),'success response')
        if path.startswith('/v1/'):
            require(a.get('security',api['security'])==[{'session':[]}],'no session')
            if method!='get':require('X-CSRF-Token' in [p['name'] for p in a['parameters']],'CSRF')
        elif path=='/h/{token}':
            require(method=='post' and a['servers']==[{'url':'https://hooks.example.com'}],'wrong public route')
            require(a['security']==[{'standardSignature':[]}],'signature must always be required')
            require({p['name'] for p in a['parameters'] if p['required']}=={'token','webhook-id','webhook-timestamp'},'missing required header')
        else:
            require(path=='/lab/{token}' and a['servers']==[{'url':'https://lab.corp.example.com'}],'lab must be isolated')
for name,s in api['components']['schemas'].items():Draft202012Validator.check_schema(s)
for embedded,standalone in [('Workflow','workflow'),('Build','build')]:
    require(api['components']['schemas'][embedded]=={k:v for k,v in schemas[standalone].schema.items() if k!='$schema'},'schema drift')
print(f"{len(ids)} OpenAPI operations checked for local references, IDs, path parameters and access declarations")
backlog=root/'planning/backlog.csv'
if backlog.is_file():
    rows=list(csv.DictReader(backlog.open()))
    prior=set()
    for r in rows:
        require(r['ID'] not in prior and r['Acceptance'],'missing or duplicate row')
        require(set(r['DependsOn'].split())<=prior,'unsatisfied dependency '+r['ID'])
        prior.add(r['ID'])
    print(f'{len(prior)} backlog items in dependency order')
profile=yaml.safe_load((root/'deployment/site-profile.example.yaml').read_text())
vhosts=profile['network']['virtual_hosts']
for key in ['lab','signed']:
    config=vhosts[key]
    paths=api['paths'][config['route']]
    require(sorted(config['methods'])==sorted(x.upper() for x in paths),'listener methods')
    for item in paths.values():
        require(item['servers'][0]['url']=='https://'+config['name'],'listener host')
require(not profile['network']['public_ingress'] and not vhosts['lab']['allow_workflows'],'pilot isolation')
require(profile['network']['default_egress']=='deny' and not profile['relay']['destinations']['qa_sink']['enabled'],'default deny')
require(set(profile['relay']['destinations']['qa_sink']['fields'])==set(schemas['notice'].schema['properties']),'notice fields')
require(profile['model']['classify']['fields']==plans['triage']['steps'][3]['inputs'],'model fields')
require(profile['execution']['max_steps']==schemas['workflow'].schema['properties']['steps']['maxItems'],'step limit')
require(profile['storage']['deletion_markers_days']>profile['storage']['backup_days'],'backup coverage')
print('Pilot hostnames, methods, limits, field sets and fail-closed defaults consistent')
