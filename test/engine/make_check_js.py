import sys
s=open(sys.argv[1]).read()
s=s.replace("registerPlugin({","globalThis.__rr={predict,checkAll,DATA,S,simulate,readTrack,readTrain}; ({")
s+='''
;(function(){ __rr.checkAll(); const c=context.sharedStorage.get('rideRequirements.check');
for (const row of c.rides) { if(!row.pred) continue; const r=__rr.predict(row.id,{}); const st=r.st; row.dbg={inv:st.numInversions,turns:[st.turnDefault,st.turnBanked,st.turnSloped],hel:st.numHelices,shel:st.shelteredLength,shsec:st.numSheltered|st.shelteredBits,prox:r.prox.scores,score:r.prox.score,parts:r.ratings.parts.map(p=>[p.kind,p.de,p.di,p.dn])};
 if (globalThis.RRTRACE) { row.trace=r.m.ptrace; } }
console.log('RRJSON '+JSON.stringify(c)); })();
'''
open(sys.argv[2],'w').write(s)
