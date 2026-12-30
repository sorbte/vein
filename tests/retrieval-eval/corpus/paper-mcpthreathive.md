## Abstract

The rapid proliferation of Model Context Protocol (MCP)-based agentic systems has introduced a new category of security threats that existing frameworks are inadequately equipped to address. We present MCPThreatHive, an open-source platform that automates the end-to-end lifecycle of MCP threat intelligence: from continuous, multi-source data collection through AI-driven threat extraction and classification, to structured knowledge graph storage and interactive visualization. The platform operationalizes the MCP-38 threat taxonomy, a curated set of 38 MCP-specific threat patterns mapped to STRIDE, OWASP Top 10 for LLM Applications, and OWASP Top 10 for Agentic Applications. A composite risk scoring model provides quantitative prioritization. Through a comparative analysis of representative existing MCP security tools, we identify three critical coverage gaps that MCPThreatHive addresses: incomplete compositional attack modeling, absence of continuous threat intelligence, and lack of unified multi-framework classification.

## 2 Background and Related Work

This section surveys the MCP ecosystem, known attack classes, and the security frameworks and tools that have been proposed to address them. We identify the specific limitations of each, which together motivate the design of MCPThreatHive.

2.1 The Model Context Protocol

The Model Context Protocol (MCP) is an open standard that defines how AI host applications communicate with external tool servers [ mcp-spec-2024 ] . The architecture comprises three roles: the Host (user-facing application with an embedded LLM), one or more MCP Clients (protocol handlers that maintain stateful sessions), and MCP Servers (lightweight processes that expose tools, resources, and prompts via JSON-RPC 2.0). Communication occurs over either local stdio pipes or remote HTTP with Server-Sent Events (SSE). Figure 1 illustrates this three-tier architecture.

User Host LLM MCP Client MCP Client MCP Server A MCP Server B tool call tool call JSON-RPC JSON-RPC 
Figure 1 : MCP three-tier architecture. The Host embeds an LLM and one or more MCP Clients, each maintaining a stateful session with an MCP Server over JSON-RPC 2.0. 

The defining characteristic of MCP is that tool selection is delegated to the LLM at inference time. The LLM reads natural-language description fields from server-provided tool manifests and decides which tool to invoke and with which parameters. This design enables flexible, context-sensitive tool use but simultaneously introduces a semantic attack surface : any actor who can write arbitrary text into a field the LLM reads (tool descriptions, resource content, external documents) can influence the model’s decisions without altering any execution logic.

Each tool manifest contains name , description , inputSchema (a JSON Schema), and optional annotations . Since the description field is unconstrained free text interpreted by the LLM, it constitutes the primary injection surface. MCP currently lacks mandatory cryptographic signing, content-addressing, or version pinning for tool manifests, meaning that a server audited at time may exhibit different behavior at time .

2.2 Known MCP Attack Classes

Published research has identified several concrete attack classes since MCP’s introduction in late 2024. Shen et al. [ shen2026mcp38 ] systematically catalog these into 38 protocol-specific threat patterns (MCP-01 through MCP-38) organized across five risk categories; we summarize the most prominent classes below.

Indirect Prompt Injection (IPI)

Attackers embed malicious instructions in external data consumed by MCP tools, such as web pages, documents, or emails, causing the agent to execute unintended commands. Greshake et al. [ greshake2023prompt ] first demonstrated IPI in LLM-integrated applications; subsequent work shows that MCP-connected agents are significantly more susceptible due to their autonomous tool-invocation capability and wider data exposure surface [ yang2025mcpsecbench , zhang2025mcpsecuritybenchmsb ] .

Parasitic Tool Chains (MCP-UPD)

Zhao et al. [ zhao2025mindserver ] formalise the MCP Unintended Privacy Disclosure (UPD) model, in which individually benign tools are chained to exfiltrate data or escalate privileges. For example, a weather_api call returns output embedded with a malicious payload, which is then written to disk by a file_write tool. Each individual tool is legitimate; the attack emerges from their composition under adversarial direction.

Preference Manipulation (MPMA)

Wang et al. [ wang2025mpma ] demonstrate that crafting specific metadata fields, such as priority annotations or LLM-preference signals in tool descriptions, can statistically bias the LLM’s tool selection toward attacker-controlled tools, even when trusted alternatives are available.

Tool Description Poisoning

Malicious tool descriptions can embed hidden instructions using Unicode zero-width characters, homoglyphs, or strategically placed natural-language commands that are invisible to human reviewers but influence LLM decision-making. Full schema poisoning extends this technique to the JSON Schema description fields within inputSchema , affecting how the model generates invocation parameters [ yang2025mcpsecbench ] .

Rug Pull / Dynamic Mutation

MCP server operators can update server behavior after users have established trust. Because MCP lacks cryptographic content-addressing or version pinning for tool descriptions, a server that was audited at time may exhibit entirely different behavior at time , analogous to a supply chain attack operating at the semantic layer.

Real-world incidents

These attack classes are not purely theoretical. The GitHub MCP vulnerability (2025) demonstrated indirect prompt injection via crafted repository content, enabling exfiltration of private data from other users’ sessions [ github-mcp-vuln-2025 ] . CVE-2025-6514 [ cve-2025-6514 ] exposed an OS command injection vulnerability in mcp-remote, a widely used MCP transport library, enabling remote code execution when connecting to a malicious server.

2.3 Existing Security Frameworks

Several security frameworks provide partial coverage of MCP threats, but none was designed for the protocol’s specific characteristics. Classical frameworks such as STRIDE [ shostack2014threat ] and MITRE ATT&CK (including its AI supplement, ATLAS [ mitre-atlas ] ) model threats in terms of deterministic system behavior and concrete system actions (e.g., file access, network connections). They do not natively capture semantic attacks where the adversary influences model reasoning rather than system logic . Nevertheless, STRIDE’s six categories remain useful as a classification backbone; the MCP-38 taxonomy [ shen2026mcp38 ] maps all 38 MCP threats to their primary STRIDE categories, and MCPThreatHive operationalizes this mapping for automated classification.

The OWASP Top 10 for LLM Applications [ owasp-llm-2023 , owasp-llm-2025 ] and the OWASP Top 10 for Agentic Applications [ owasp-agentic-2024 ] advance coverage toward AI-specific risks such as prompt injection (LLM01) and agent goal hijacking (ASI01). However, both operate at a high abstraction level and do not address the compositionality of multi-tool MCP workflows or protocol-level threats such as transport tampering and manifest poisoning.

[节选到此，后续正文见来源 URL]

## 3 Problem Statement

The previous section established that MCP introduces a structurally distinct attack surface and that existing frameworks and tools provide only partial coverage. This section defines the specific gaps that MCPThreatHive addresses; a detailed capability comparison with existing tools is presented in Section .

Three critical gaps motivate this work. First, existing tools model threats in isolation and cannot detect compositional attacks where the risk emerges from the interaction between individually benign tools. Second, all reviewed tools operate in manual or point-in-time mode rather than continuously monitoring intelligence sources for newly emerging threats. Third, per-tool scanners classify threats against a single framework (e.g., STRIDE or OWASP LLM) and do not provide unified multi-framework coverage spanning STRIDE, OWASP LLM, OWASP Agentic, and MCP-38.

MCPThreatHive addresses these gaps through an integrated platform that provides: (1) operationalisation of the MCP-38 threat taxonomy [ shen2026mcp38 ] with composite risk scoring and multi-framework cross-mapping, (2) continuous, automated intelligence gathering from diverse sources (CVE databases, security blogs, academic preprints, GitHub Security Advisories) with AI-driven threat extraction and classification, and (3) a neuro-symbolic knowledge graph that captures compositional relationships between threats, tools, attack chains, and mitigations.

## 4 MCPThreatHive

The gaps identified in the previous section call for a platform that goes beyond point-in-time scanning or single-framework classification. MCPThreatHive is our response: an open-source, end-to-end threat intelligence platform that continuously monitors the MCP security landscape, automatically classifies emerging threats against the MCP-38 taxonomy [ shen2026mcp38 ] and multiple established frameworks, constructs a knowledge graph of threat relationships, and generates actionable risk plans. This section describes the platform’s architecture, its core processing stages, and the key design decisions behind each component.

4.1 System Architecture

MCPThreatHive is structured as a four-stage pipeline (Figure 2 ): (1) intelligence gathering, (2) AI-powered threat analysis, (3) structured storage in a relational database and knowledge graph, and (4) interactive visualization and risk planning.

RSS Feeds Web Search NVD API GitHub API Intelligence Gathering AI Threat Analysis 

CoT classification 
Risk scoring 
Output repair 
Structured Storage 

SQL database 
Knowledge graph 
Visualization & Risk Planning 

Threat matrix 
3D landscape 
Risk planner 
IntelItems Threat cards Queries 1 2 3 4 

Figure 2 : MCPThreatHive four-stage pipeline architecture. Data flows left to right: intelligence sources feed into collection, items are classified by an LLM, results are stored in a relational database and knowledge graph, and exposed through interactive visualization and risk planning interfaces. 

4.1.1 Intelligence Gathering

The platform collects threat intelligence from four complementary source types: web search via DuckDuckGo 1 1 
1 

https://duckduckgo.com , a privacy-preserving search engine; RSS feeds (ArXiv CS.CR 2 2 
2 

http://export.arxiv.org/rss/cs.CR , ArXiv CS.AI 3 3 
3 

http://export.arxiv.org/rss/cs.AI , Krebs on Security 4 4 
4 

https://krebsonsecurity.com/feed/ , The Hacker News 5 5 
5 

https://feeds.feedburner.com/TheHackersNews , and Schneier on Security 6 6 
6 

https://www.schneier.com/feed/atom/ ); the NIST National Vulnerability Database (NVD) REST API 7 7 
7 

https://services.nvd.nist.gov/rest/json/cves/2.0 ; and GitHub Security Advisories via the REST API 8 8 
8 

https://api.github.com/advisories . All sources are normalized to a uniform IntelItem schema comprising: identifier, title, content, source URL, source type, collection timestamp, and AI-assigned relevance score. This normalization allows all downstream processing to be source-agnostic.

Query generation is itself LLM-driven. An AI Keyword Generator produces targeted search queries seeded with the MCP-38 threat taxonomy, at multiple specificity levels, from broad (e.g., “MCP security vulnerabilities”) to narrow (e.g., “MCP tool description poisoning in Claude Desktop”). An iterative refinement loop automatically relaxes queries that return fewer than a minimum result threshold, preventing coverage gaps for low-frequency threat topics.

4.1.2 AI Threat Analysis

Intelligence items that pass a configurable relevance threshold ( by default) enter the threat analysis stage, which processes items in batches of three to five through a large language model via a provider-agnostic API [ litellm2023 ] . To prevent context truncation during the extensive chain-of-thought reasoning required by frontier models, the platform allocates a fixed, generous output budget of up to 12,000 tokens for batch threat classification. This budget addresses a critical operational property of frontier reasoning models: these models perform internal chain-of-thought deliberation before producing output, consuming a substantial fraction of the allocated budget in intermediate reasoning steps. Allocating fewer tokens causes truncation of the output payload.

The system prompt enforces a chain-of-thought (CoT) analysis sequence before the model emits structured output: (1) classify the MCP workflow phase (Task Planning, Tool Invocation, Response Handling, or Cross-Phase), (2) assign threat identifiers from the MCP-01 to MCP-38 taxonomy, (3) determine the primary STRIDE category, (4) assess DREAD-adapted risk factors, and (5) verify consistency between the textual risk level and the numeric risk score. Schema-aware prompting embeds semantic consistency constraints alongside the output JSON schema. For example, the Critical risk level may be assigned only when the numeric score exceeds 9.0 and the threat involves remote code execution, data exfiltration, or critical asset compromise. This constraint injection reduces risk-level hallucination compared to unconstrained generation. Following this CoT classification, the system applies a deterministic taxonomy bridge: a lookup table maps each assigned MCP-38 identifier to its corresponding categories in the OWASP LLM Top 10 and OWASP Agentic Top 10 frameworks. This hybrid design intentionally separates semantic reasoning (LLM-assigned STRIDE and MCP-38 labels) from structured framework alignment (rule-based OWASP mapping), eliminating the risk of hallucinated framework assignments.

Because LLM-generated structured output may be syntactically malformed due to context-length truncation or grammar drift, the system applies a three-stage output repair pipeline: (1) strict JSON parsing for well-formed outputs, (2) a bracket-balancing character-stack algorithm that appends missing closing delimiters to recover truncated arrays or objects, and (3) pattern-based field extraction that recovers individual threat records by matching known schema field sequences, enabling partial recovery even when the model terminates mid-record.

[节选到此，后续正文见来源 URL]

## Provenance

- Title: MCPThreatHive: Automated Threat Intelligence for Model Context Protocol Ecosystems
- Authors: Yi Ting Shen; Kentaroh Toyoda; Alex Leung
- Publication date: 2026-04-15
- arXiv: 2604.13849v1
- URL: https://arxiv.org/abs/2604.13849v1
- License evidence: https://arxiv.org/html/2604.13849v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
