import json,sys,re
def load(f):
    r={}
    for l in open(f,errors='replace'):
        m=re.search(r'RRJSON (\{.*\})',l.rstrip('\n'))
        if m: r=json.loads(m.group(1))
    return {x['id']:x for x in r['rides']}
a=load(sys.argv[1]); K='e i n maxSpeed avgSpeed time length posG negG latG air drops drop'.split()
sk=[14]; te=[0,0,0]; n=0
for id,x in sorted(a.items()):
    p=x.get('pred')
    if not p: print(id,x['name'][:18],x['typeName'],x.get('error')); continue
    A=x['actual']; n+=1
    for i,k in enumerate('ein'): te[i]+=abs(A[k]-p[k])
    print(id,x['name'][:18],x['typeName'][:16],'m%d'%x['mode'],' '.join(f"{k}:{A[k]:g}/{p[k]:g}"+('' if abs(A[k]-p[k])<1e-6 else '*') for k in K),p['end'],'cars',p['cars'],'pc',p['pieces'])
print(n,[round(t/n/100,3) for t in te])
