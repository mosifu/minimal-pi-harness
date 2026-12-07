import io, json, os, shutil, subprocess

root = os.getcwd()
out = []

# 1. 跨零点闲忙边界：东八区 21:59/22:00/07:59/08:00 已测；补跨日 epoch
node_check = r'''
const {isIdleTime}=require("./dist/cost/pricing.js");
const bj=(d,h,m)=>Date.UTC(2026,11,d,h-8,m);
const cases=[
 [bj(6,21,59),false,"12-06 21:59 忙"],
 [bj(6,22,0),true,"12-06 22:00 闲"],
 [bj(7,7,59),true,"12-07 07:59 闲"],
 [bj(7,8,0),false,"12-07 08:00 忙"],
];
for(const [t,exp,name] of cases){
 const got=isIdleTime(t);
 console.log(name,"expected=",exp,"got=",got,got===exp?"PASS":"FAIL");
}
'''
r = subprocess.run(["node", "-e", node_check], cwd=root, capture_output=True, text=True)
out.append("=== 跨日闲忙边界 ===")
out.append(r.stdout.strip())
out.append(r.stderr.strip())

# 2. 台账并发写：20 个进程同时 append，检查记录数
home = os.path.join(root, "test-artifacts", "qa-r5-concurrent")
shutil.rmtree(home, ignore_errors=True)
os.makedirs(home, exist_ok=True)
cost_file = os.path.join(home, "costs.jsonl")

script = r'''
const {CostLedger}=require("./dist/cost/ledger.js");
const l=new CostLedger(process.argv[2]);
l.append({sessionId:"s-"+process.pid,runId:"r-"+process.pid,at:Date.now(),model:"m",
 cost:{inputTokens:1,billableInputTokens:1,outputTokens:1,cacheReadTokens:0,cacheWriteTokens:0,
 tier:"idle",price:{input:0,output:0,cacheRead:0},inputCost:0,outputCost:0,cacheReadCost:0,cacheWriteCost:0,totalCost:0,unpriced:true}});
'''
procs = []
for i in range(20):
    procs.append(subprocess.Popen(["node", "-e", script, cost_file], cwd=root,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
for p in procs:
    p.wait()

with io.open(cost_file, encoding="utf-8") as f:
    lines = [l for l in f if l.strip()]
valid = 0
for line in lines:
    try:
        json.loads(line)
        valid += 1
    except Exception:
        pass
out.append("")
out.append("=== 台账并发写 20 进程 ===")
out.append("总行数=%d 有效JSON=%d 结论=%s" % (len(lines), valid, "PASS" if valid == 20 else "FAIL"))

with io.open("test-artifacts/EV-R5-CONCURRENT.txt", "w", encoding="utf-8", newline="\n") as f:
    f.write("\n".join(out) + "\n")
print("\n".join(out))
