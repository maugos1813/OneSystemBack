import json,gzip,struct,collections,re,sys
CLASSES=["motorway","motorway_link","trunk","trunk_link","primary","primary_link","secondary","secondary_link","tertiary","tertiary_link","unclassified","residential","living_street"]
CIDX={c:i+1 for i,c in enumerate(CLASSES)}
SYMBOLIC={"IT:urban":50,"IT:rural":90,"IT:trunk":110,"IT:motorway":130,"urban":50,"rural":90}
def parse(v):
    """km/h as an int 5..200, or 0 when it says no usable number (none, signals, walk, conditional text...)."""
    if v is None: return 0
    best=0
    for part in str(v).split(";"):
        part=part.strip()
        if part in SYMBOLIC: n=SYMBOLIC[part]
        else:
            m=re.fullmatch(r"(\d{1,3})(\s*km/h)?",part)
            if not m: continue
            n=int(m.group(1))
        if 5<=n<=200: best=max(best,n)   # several values: the highest (fewest false alarms)
    return best
def zz(n): return (n<<1)^(n>>63)
def varint(n,out):
    while True:
        b=n&0x7f; n>>=7
        if n: out.append(b|0x80)
        else: out.append(b); break
stats=collections.Counter(); cls_total=collections.Counter(); dropped=collections.Counter()
body=bytearray(); count=0; pts_total=0; hgv_n=0; dir_n=0
with open("limited.geojsonseq","rb") as f:
    for line in f:
        line=line.strip(b"\x1e \n")
        if not line: continue
        feat=json.loads(line); p=feat["properties"]; coords=feat["geometry"]["coordinates"]
        cls=CIDX.get(p.get("highway"),0)
        base=parse(p.get("maxspeed")); fwd=parse(p.get("maxspeed:forward")) or base; bwd=parse(p.get("maxspeed:backward")) or base
        hgv=parse(p.get("maxspeed:hgv"))
        if not (fwd or bwd): dropped[p.get("maxspeed") or "forward/backward only unusable"]+=1; continue
        if len(coords)<2: continue
        cls_total[p.get("highway")]+=1
        body.append(cls); body.append(fwd); body.append(bwd); body.append(hgv)
        varint(len(coords),body)
        la=lo=0
        for x,y in coords:
            ilat=round(y*1e6); ilon=round(x*1e6)
            varint(zz(ilat-la),body); varint(zz(ilon-lo),body); la,lo=ilat,ilon
        count+=1; pts_total+=len(coords); hgv_n+= 1 if hgv else 0; dir_n+= 1 if fwd!=bwd else 0
data=b"RSL1"+struct.pack("<I",count)+bytes(body)
open("roadspeed-it.bin","wb").write(data)
gz=gzip.compress(data,9); open("roadspeed-it.bin.gz","wb").write(gz)
print("ways",count,"points",pts_total,"raw MB",round(len(data)/1048576,1),"gz MB",round(len(gz)/1048576,1))
print("with hgv limit",hgv_n,"direction-dependent",dir_n)
print("by class",dict(cls_total.most_common()))
print("dropped (no usable number)",sum(dropped.values()),dict(dropped.most_common(8)))
