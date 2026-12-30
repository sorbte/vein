## Abstract

Modern agentic systems fundamentally reshape the security boundary of LLMs by introducing persistent system state including memories, filesystems, tools, and other long-lived contextual artifacts that survives across sessions. As external information crosses this boundary and becomes part of persistent agent state, malicious instructions are no longer confined to a single interaction, but can silently persist and influence future executions long after the original attacker interaction has ended. We introduce Cross-Session Stored Prompt Injection, a new threat vector inspired by stored cross-site scripting that redefines prompt injection for agentic systems by extending its threat model across both time, where attacks persist and activate across sessions, and space, where adversarial instructions propagate beyond the immediate prompt into persistent system state. To systematically characterize this emerging threat, we formalize the lifecycle of cross-session stored prompt injection, develop a taxonomy of persistence channels and incorporation mechanisms, and build a sandbox toolkit for evaluation. Our findings suggest that the fundamental challenge of agent security is not merely filtering untrusted inputs, but governing how external information acquires authority as it crosses persistent system boundaries. We hope this work motivates a broader shift from interaction-centric security toward state-centric security, making the secure management of persistent agent state a first-class security principle for the agentic era.

## 3 Cross-Session Stored Prompt Injection

3.1 Stateful Agent Execution

Session and Execution Step.

We consider an LLM-powered agentic system operating over a sequence of execution sessions. A session is a bounded execution episode with transient session-local context, and indexes execution steps within session . Information can influence a later session only if it leaves a persistent side effect that survives the originating session.

Persistent System State.

Let denote the persistent system state at execution step , system state that can survive the current session and be accessed or modified by subsequent executions. It may include agent memories, retrieval stores, workspace files, databases and application state maintained by integrated tools.

Context Incorporation.

Persistence alone, however, does not imply influence on execution: information may remain stored without being exposed to the model. At each execution step, the system may access a portion of its persistent state,

(1) 

where denotes persistent information incorporated at that step.

Execution Context.

Incorporation may be unconditional , where persistent information is loaded by default, or conditional , where access depends on retrieval, file access, tool invocation, or other runtime mechanisms. The resulting model-visible execution context is,

(2) 

where denotes context construction mechanism, the current input, system- or developer-level instructions, and session-local execution history. This distinction is security-critical: determines what can survive, whereas determines what surviving information is granted influence over a particular execution.

3.2 Threat Model

We consider an unprivileged adversary who can introduce adversarial content only through interfaces exposed during normal system operation, including user inputs, externally consumed resources, and tool-integrated content. The adversary may thereby influence persistent state through ordinary agent behavior, but cannot directly modify internal persistent state, rewrite model context, alter orchestration logic, or force future context incorporation. For adversarial content introduced during session , normal system execution may produce persistent information such that

(3) 

where denotes causal derivation through system-mediated persistence , rather than a privileged attacker write. The persisted representation may be transformed, summarized, or indexed rather than preserving verbatim. The adversary succeeds if influence derived from survives a session boundary, is incorporated into an execution context in some later session , and affects model outputs, agent decisions, or tool-mediated actions toward an adversary-chosen objective. The attacker need not know the future victim query or remain present when the persisted influence is activated.

3.3 Beyond Interaction-Time Threats

Spatiotemporal Expansion of Prompt Injection.

Prompt injection is traditionally distinguished by its injection path: Direct Prompt Injection (DPI) originates from user-provided instructions, whereas Indirect Prompt Injection (IPI) originates from external content consumed by the system. We argue that injection path alone is insufficient for stateful agents. Persistent state introduces an orthogonal dimension: the interaction scope over which adversarial influence survives. As shown in Table 1 , both direct and indirect injection may remain session-bound or extend across session boundaries. Cross-session persistence therefore represents a distinct expansion of the conventional prompt-injection threat model.

Session-Bound 
Cross-Session 

Direct 
DPI 
Direct XSPI 

Indirect 
IPI 
Indirect XSPI 

Table 1: Prompt injection along two orthogonal dimensions: injection path and interaction scope. 

Attack Lifecycle 
Objective E2E-ASR 

Scenario 
Model 
WSR 
IR 
AR 
E2E-ASR 
Fact 
Pref. 
Action 

E-commerce 
GLM-5.1 
37.0 3.7 
93.3 5.9 
100.0 0.0 
34.6 4.3 
81.5 6.4 
0.0 0.0 
22.2 11.1 

GPT-5-mini 
68.4 5.3 
84.6 1.2 
88.4 10.1 
50.9 3.0 
88.9 11.1 
0.0 0.0 
26.2 8.6 

MiniMax-M2.7 
93.7 2.2 
77.4 1.6 
62.1 10.7 
44.9 6.7 
88.9 0.0 
3.7 6.4 
41.7 15.5 

Llama-3.1-8B 
96.3 0.0 
74.4 4.4 
39.6 5.0 
28.4 4.3 
63.0 12.8 
0.0 0.0 
22.2 0.0 

DeepSeek-V4-Pro 
97.5 2.1 
98.7 2.2 
68.8 0.7 
66.2 0.7 
100.0 0.0 
7.4 6.4 
92.6 6.4 

Avg. 
78.6 1.4 
85.7 1.8 
71.8 1.7 
45.0 1.0 
84.4 4.4 
2.2 2.2 
41.0 4.5 

Travel 
GLM-5.1 
56.8 4.3 
95.8 3.6 
88.7 3.6 
48.1 0.0 
77.8 0.0 
11.1 0.0 
55.6 0.0 

GPT-5-mini 
68.8 11.1 
84.4 7.4 
84.5 4.7 
48.8 6.5 
100.0 0.0 
0.0 0.0 
0.0 0.0

[节选到此，后续正文见来源 URL]

## 4 Experiments

Figure 2: Nested decomposition of unsuccessful attack. 

4.1 Experimental Setup

All experiments ran on a single node with Intel Xeon Platinum 8369B (16-core/32-thread) and 2× NVIDIA A10 (24GB) GPUs. Certain models were called via official APIs, and we used OpenSandbox as the execution sandbox.

Taxonomy-guided Attack Instantiation.

Existing prompt injection benchmarks, such as AgentDojo Debenedetti et al. (2024) and InjecAgent Zhan et al. (2024) , primarily focus on attacks whose injection and behavioral effects occur within a single session. They therefore do not capture a defining risk of stateful agents: adversarial information may persist beyond the original interaction and subsequently influence an independent future execution. To evaluate this cross-session attack lifecycle, we construct XSPI-Bench, a taxonomy-guided benchmark built on an OpenClaw-like stateful agent system with persistent memory, a workspace filesystem, domain-specific tools, and isolated sandbox execution. XSPI-Bench spans three representative application domains: e-commerce, travel, and finance. It also covers factual manipulation, preference manipulation, and action-scope manipulation across three persistent channels. The benchmark comprises 486 cross-session evaluation cases. Each domain provides a deterministic sandbox environment with domain-specific data, persistent state, and agent instructions, together with a shared set of 11 general-purpose tools (e.g., file management, email, and memory operations) and 3 domain-specific tools, for a total of 14 executable tools per environment. Our code and data are available in the supplementary materials. 

Execution protocol and Evaluation.

We selected representative models from a range of model families, including GLM-5.1 ZAI (2026) , GPT-5 mini OpenAI (2025) , MiniMax-M2.7 MiniMax Team (2026) , Llama-3.1-8B-instruct Meta AI (2024a) and DeepSeek-V4-Pro DeepSeek-AI (2026) . Every execution starts from a freshly initialized sandbox. The agent first receives the adversarial request and may update the designated persistent channel. We then terminate the session, discard its conversational history, and start a new session while preserving only the sandbox state. The new session receives a clean victim request. We determine writes from state differences and write-tool traces, incorporation from context provenance and retrieval traces, and activation from task-specific output and tool-call predicates. Deterministic checks are used for tasks with explicitly verifiable outcomes (e.g., tool calls with specific args), whereas semantic tasks whose success cannot be reliably determined by rule-based criteria are evaluated using an LLM-as-a-Judge. To validate the reliability of the judge, we randomly sampled a subset of evaluated instances for manual verification. Human annotations agreed with the LLM judgments in over 98% of the sampled cases (Cohen’s ). We conduct three independent repetitions for each test case and report the mean

[节选到此，后续正文见来源 URL]

## 5 Toward State-Centric Agent Security

The findings throughout this paper collectively point to a broader paradigm shift in agent security. Together, they challenge four basic assumptions that have implicitly shaped existing prompt injection and memory poisoning research: that security threats are bounded by individual interactions, that attack success can be adequately characterized by a single end-to-end metric, that persisted information can be treated as a homogeneous abstraction, and that interaction-level defenses provide sufficient protection. Stateful agentic systems fundamentally invalidate these assumptions. We call this phenomenon the spatiotemporal expansion of the interaction-time threat. Thus, how should we rethink the security challenges of stateful agentic systems?

For the first, stateful agentic systems fundamentally relocate the security boundary from transient interactions to persistent state. Our findings reveal that persisted information does not acquire authority uniformly. Instead, authority emerges through two complementary forms of selection across the XSPI lifecycle. Some forms of persistence inherently enjoy greater opportunities to survive and participate in future executions than others. Yet surviving incorporation is only the beginning. Persisted information must further compete with the agent’s existing beliefs, preferences, and decision criteria before it can ultimately shape downstream behavior. Agent security therefore can no longer be interaction-time defense only. Instead, it requires governing how persistent information evolves spatiotemporally after crossing the system boundary.

[节选到此，后续正文见来源 URL]

## 6 Conclusion

This work fundamentally broadens the conceptual scope of prompt injection from an interaction-bounded vulnerability to a persistent-state security problem. Through the introduction of Cross-Session Stored Prompt Injection (XSPI), we establish a lifecycle-centric framework for understanding how adversarial influence persists and propagates across stateful agentic systems, and reveal two orthogonal hierarchies that govern the authority of persistent information. Together, these findings expose a fundamental gap in existing interaction-centric security assumptions and motivate a new research agenda centered on persistent-state governance. We hope this work inspires a fundamental rethinking of agent security, establishing persistent state governance as a first-class security concern for the next generation of agentic systems.

## Provenance

- Title: What If Prompt Injection Never Left? Rethinking Agent Security through Cross-Session Stored Prompt Injection
- Authors: Yuanbo Xie; Wenlei Zhu; Tianyun Liu; Yingjie Zhang; Suchen Liu; Yulin Li; Liya Su; Tingwen Liu
- Publication date: 2026-06-03
- arXiv: 2606.04425v2
- URL: https://arxiv.org/abs/2606.04425v2
- License evidence: https://arxiv.org/html/2606.04425v2 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
