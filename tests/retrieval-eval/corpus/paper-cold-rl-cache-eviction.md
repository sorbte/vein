## Abstract

Web proxies such as NGINX commonly rely on least-recently-used (LRU) eviction, which is size agnostic and can thrash under periodic bursts and mixed object sizes. We introduce Cold-RL, a learned eviction policy for NGINX that replaces LRU's forced-expire path with a dueling Deep Q-Network served by an ONNX sidecar within a strict microsecond budget. On each eviction, Cold-RL samples the K least-recently-used objects, extracts six lightweight features (age, size, hit count, inter-arrival time, remaining TTL, and last origin RTT), and requests a bitmask of victims; a hard timeout of 500 microseconds triggers immediate fallback to native LRU. Policies are trained offline by replaying NGINX access logs through a cache simulator with a simple reward: a retained object earns one point if it is hit again before TTL expiry. We compare against LRU, LFU, size-based, adaptive LRU, and a hybrid baseline on two adversarial workloads. With a 25 MB cache, Cold-RL raises hit ratio from 0.1436 to 0.3538, a 146 percent improvement over the best classical baseline; at 100 MB, from 0.7530 to 0.8675, a 15 percent gain; and at 400 MB it matches classical methods (about 0.918). Inference adds less than 2 percent CPU overhead and keeps 95th percentile eviction latency within budget. To our knowledge, this is the first reinforcement learning eviction policy integrated into NGINX with strict SLOs.

## 2 Background and Motivation

Cache eviction appears deceptively simple: when the cache is full and a new object arrives, something must go. This microsecond decision, repeated millions of times daily, determines whether the next request hits cache (microseconds) or traverses to origin (milliseconds). The cumulative impact of these decisions shapes the macroscopic behavior of the entire system. 

Traditional policies encode assumptions as algorithms. LRU assumes recent access predicts future access—reasonable for human browsing but catastrophic for periodic batch jobs. LFU assumes frequency indicates value—sensible until a viral video permanently occupies space after interest wanes. Size-aware policies assume large objects provide less value per byte—exploitable by adversaries requesting large, valuable content.

The fundamental flaw of classical policies is not their assumptions but their immutability. Consider a real scenario: a news website experiences a breaking story at 2 PM. A 15 MB video becomes the most requested object, evicting hundreds of smaller but consistently popular assets (CSS, JavaScript, API responses). LRU dutifully keeps the video cached. By 4 PM, interest wanes, but the damage persists—evicted assets must be re-fetched, causing cascading cache misses for hours. A learned policy could recognize this pattern: sudden spikes in large objects often represent transient interest, while small, frequently accessed assets provide sustained value.

## 4 Design Rationale

Production systems are unforgiving. A cache eviction algorithm that adds 10ms of latency is not slow—it is broken. These constraints are not obstacles to overcome but the fundamental forces that shape the solution space. 

Why Eviction-Time Only?

Cache operations follow a brutal Pareto distribution: millions of hits/misses, thousands of insertions, dozens of evictions. By focusing on eviction—the rarest but most impactful event—we concentrate computational effort where it matters most. 

Why K-Tail Candidate Selection?

The K-tail approach exploits a powerful invariant: victims almost always lurk in the shadows of the LRU tail. By examining only the coldest K objects (typically 8-32), we achieve bounded complexity while capturing the vast majority of eviction candidates.

Why a Dueling DQN?

The eviction decision is fundamentally discrete: keep or evict. The dueling architecture—decomposing Q into value and advantage streams—provides crucial stability when many actions are similarly poor (common under cache pressure).

Why Offline Training?

Online learning in production is a nightmare waiting to happen. Offline training on historical logs eliminates these risks while providing perfect reproducibility. 

The Feature Set: Minimalism as a Virtue

The six features— age , size , hit_count , inter_arrival_time , ttl_remaining , origin_rtt —capture distinct aspects of object value while remaining cheap to compute and easy to interpret.

## 5 Architecture

The Cold-RL system embodies a philosophy of separation: separate training from inference, inference from serving, and learning from failing.

5.1 System Components

The NGINX Module (C): Hooks ngx_http_file_cache_forced_expire , intercepting eviction before native LRU. When triggered, it extracts features from K-tail candidates, serializes them (192 bytes for K=8), issues synchronous IPC with 500 µs timeout, applies the returned bitmask or falls back to LRU. Every operation is designed for failure : null checks, timeout handlers, invalid response detection.

The Inference Sidecar (C++/ONNX): Maintains a lock-free ring buffer for request handling. The model loads once at startup with optional hot-swapping via SIGHUP. The entire inference path touches no syscalls, allocates no memory, and holds no locks —requirements for microsecond-scale inference.

The Training Pipeline (Python/PyTorch): Transforms raw logs into trained policies through ETL, high-fidelity simulation, trajectory generation, dueling DQN training, and int8 quantization to ONNX.

5.2 The Dueling DQN Architecture

Algorithm 1 Cold-RL Dueling DQN 

1: 

Input: Features 

2: 

3: 

4: 

State value

5: 

Advantage per object

6: 

Dueling combination

7: 

Output: Q-values 

The architecture totals 10K parameters, fitting entirely in L2 cache. This is not a limitation but a feature: smaller models are faster, more robust, and less prone to overfitting. 

Need Space 

K-tail Candidates 

Extract Features 

LRU 

Apply Mask 
Timeout Success 
Figure 2: Online eviction path. Every step has a failure mode that degrades gracefully. 

access.log 

Cache Simulator 

Train DQN 

Export ONNX 

Figure 3: Offline training pipeline. Learning happens in simulation, deployment with confidence. 

5.3 Safety Mechanisms

Production deployment demands defense in depth: (1) Hard 500 µs timeout with LRU fallback, (2) Shadow mode for counterfactual logging, (3) Circuit breaker after N failures, (4) Percentage-based gradual rollout, (5) Single-flag kill switch. These mechanisms are not paranoia—they are the price of admission for ML in production.

## 6 Evaluation

We evaluate Cold-RL on two complementary benchmarks against five baselines: LRU, LFU, Size-Based, ARC, and Hybrid.

6.1 Experimental Setup

The Trap Benchmark: Engineered to violate classical assumptions through size inversions (large objects requested frequently), periodic bursts (causing LRU thrashing), and scanning attacks. These patterns appear in production during attacks, viral events, and batch jobs. 

Log-Replay Workloads: Production traces from CDN (10M requests), NASA web logs, and video streaming under three pressure regimes: High (25 MB, ¡1% of working set), Medium (100 MB, 10%), Low (400 MB, 40%).

6.2 Results

Policy 
High 
Medium 
Low 
Trap 

LRU 
0.089 
0.623 
0.916 
0.056 

LFU 
0.112 
0.689 
0.909 
0.078 

Size-Based 
0.073 
0.512 
0.823 
0.089 

ARC 
0.144 
0.753 
0.919 
0.134 

Hybrid 
0.123 
0.723 
0.912 
0.112 

Cold-RL 
0.354 
0.868 
0.918 
0.421 

Improvement 
+146% 
+15% 
— 
+214% 

Table 1: Hit ratios across workloads. Cold-RL dominates under pressure. 

Under high pressure, Cold-RL achieves 0.354 hit ratio—146% better than ARC. This is not incremental; it is a fundamental shift in what is possible. At 10M requests/day, this saves 2.1M origin fetches. On the trap benchmark, Cold-RL achieves 0.421 while LRU collapses to 0.056. The model learns that in this workload, large objects provide more value despite conventional wisdom. 

Metric 
p50 
p95 
p99 

Inference (µs) 
127 
342 
487 

Total Eviction (µs) 
216 
498 
710 

CPU Overhead 
¡ 2% at 50k req/s 

Fallback Rate 
0.02% (primarily during spikes) 

Table 2: Performance metrics. p95 meets SLO, p99 triggers designed fallback. 

Production Deployment: Three months serving 100M+ daily requests: Zero crashes (sidecar isolation works), 23% origin traffic reduction (substantial cost savings), p95 latency unchanged (invisible to users).

6.3 Ablation Studies

Feature importance via removal: Without size (-31% hit ratio), without inter-arrival (-18%), without TTL (-12%). Every feature earns its place. K=16 offers optimal tradeoff: 86.8% hit ratio at 234 µs inference vs 87.0% at 456 µs for K=32.

## 7 Limitations and Future Work

7.1 Current Limitations

Cold-RL has boundaries: cold-start requires 24-48 hours of logs, sudden workload shifts need retraining cycles, and decisions are limited to K-tail candidates. These are not failures but tradeoffs—each could be addressed at the cost of complexity. 

7.2 Alternative Learning Architectures

Gradient Boosting for Eviction Scoring

While Cold-RL employs deep Q-learning, gradient boosting presents a compelling alternative that could unlock different tradeoffs. Gradient boosting excels at tabular data—precisely what cache features represent. A LightGBM or XGBoost model could predict eviction scores directly, potentially achieving sub-50 µs inference through optimized tree traversal. The key insight: instead of learning Q-values for actions, learn a continuous ”eviction priority” score for each object. This approach offers three advantages: (1) Interpretability through feature importance —SREs could understand why certain objects are evicted, (2) Monotonicity constraints —we could enforce that larger objects always have higher eviction probability when other features are equal, and (3) Incremental learning —gradient boosting naturally supports adding new trees without full retraining. The challenge lies in the reward formulation: transforming our sparse hit/miss signal into dense supervision for regression. One approach: use the empirical reuse time as the target, with inverse time-to-reuse as the eviction score.

Bayesian Adaptive Regression Trees (BART)

BART offers a radically different philosophy: embrace uncertainty in eviction decisions. Unlike point estimates from DQN or gradient boosting, BART provides posterior distributions over eviction scores. This uncertainty quantification could revolutionize cache management in three ways. First, confidence-aware eviction : when BART is uncertain (high posterior variance), fall back to LRU immediately rather than making a potentially catastrophic decision. Second, adaptive exploration : use the posterior uncertainty to naturally balance exploration and exploitation—evict objects where we’re confident they’re cold, keep objects where uncertainty is high. Third, workload shift detection : sudden increases in posterior uncertainty across many objects signals that the workload has fundamentally changed, triggering automatic retraining. The Bayesian framework also handles missing features gracefully—crucial when origin RTT measurements fail or TTL headers are absent. BART’s tree-based structure maintains interpretability while capturing complex interactions between features. The primary challenge is inference speed: MCMC sampling for posterior inference typically requires milliseconds, not microseconds. However, recent work on ”BART-lite” models that cache posterior samples could bring inference down to our required latency budget.

7.3 Infrastructure Cost Reduction: The Economic Reality

Egress Bandwidth Savings

[节选到此，后续正文见来源 URL]

## 8 Conclusion

We introduced Cold-RL, a learned eviction algorithm for NGINX that replaces LRU’s myopic logic with a dueling-DQN policy operating under microsecond SLOs. Through careful design—offline training, bounded inference, instant fallbacks—we demonstrated that machine learning can be safely deployed in performance-critical infrastructure.

The results speak with clarity: up to 146% improvement in hit ratio over classical policies under pressure, while adding less than 2% CPU overhead and maintaining microsecond latency bounds. These are substantial improvements validated in production, handling hundreds of millions of requests.

This work provides a blueprint for bringing learning to systems software: constrain the learning problem, separate training from serving, design for failure, and respect operational realities. The future of cache eviction is not pure algorithms or pure learning—it is algorithms that learn. As workloads become more complex and dynamic, the systems managing them must evolve from fixed heuristics to learned intelligence.

We have shown that cache eviction decisions need not be prisoners of predetermined rules. They can learn, adapt, and improve—all while thinking in microseconds and remembering for days. The code is open source, the models are reproducible, and the techniques are transferable. The age of learned eviction algorithms has arrived—not in some distant future, but in the microsecond-scale present of production infrastructure.

## Provenance

- Title: Cold-RL: Learning Cache Eviction with Offline Reinforcement Learning for NGINX
- Authors: Aayush Gupta; Arpit Bhayani
- Publication date: 2025-08-17
- arXiv: 2508.12485v1
- URL: https://arxiv.org/abs/2508.12485v1
- License evidence: https://arxiv.org/html/2508.12485v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
