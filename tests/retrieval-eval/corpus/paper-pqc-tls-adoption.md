## Abstract

Anticipating Q-day security concerns, major CDNs and cloud providers are migrating to post-quantum cryptography (PQC). While existing literature benchmarks PQC performance, empirical research evaluating real-world adoption data remains scarce. We present an empirical assessment of PQC deployment across seven critical protocols (HTTPS, LDAPS, SMTPS, IMAP-SSL, POP3-SSL, TELNETS, and RDP) using 10,000 target IP addresses per protocol. At the origin-server level, PQC algorithm support reaches 9.1% for HTTPS and 7.39% for LDAPS, while falling below 1% for all other evaluated protocols. At the entity level, PQC support is 11% for HTTPS and 5.4% for LDAPS, while the remaining protocols have less than 5% of entities supporting PQC on the hosted servers. We further correlate these adoption trends against organizational digital and financial footprint, and industry sectors, yielding a multi-dimensional empirical assessment of PQC deployment. Finally, at the domain level, we perform a comparative analysis of PQC adoption in Cloudflare-hosted domains against baseline Cloudflare datasets. Collectively, our findings provide critical insights into the current state of PQC readiness over Transport Layer Security (TLS).

## II Data Collection & Processing

In this section, we present the data collection and processing methodologies of PQC key exchange (KEX) algorithms pertinent to the selected protocols in TLS. We provide the details below.

II-A Scan Target List 

Bitsight has built an in-house internet scanning platform called GROMA that maintains a continuous global survey of the public-facing Internet. More details are available here [ 10 ] . We use GROMA data to create a list of 10,000 IPv4 addresses per port for the seven selected services to conduct a limited scan. We then utilize OpenSSL (v3.5) for fingerprinting the TLS handshake messages and use an in-house developed tool to perform a large-scale scan on the selected target list. We use an authorized GCP (Google Cloud Platform) instance to perform the scan.

II-B KEX Algorithm Extraction From TLS Handshake 

Several resources [ 11 , 12 ] explained the TLS handshake processes in detail. Essentially, the core of the TLS handshake is the ‘ClientHello’ and ‘ServerHello’ messages, where at first the client initiates the negotiation process by sending a message to the server with its supported TLS versions, a client random number, and a list of supported cipher suites or cryptographic algorithms. The server then responds with its chosen TLS version, a server random number, a digital certificate, and the specific cipher suite it selected. The response message sent by the server includes the key exchange algorithm it selected for the specific TLS communication. We extract the negotiated algorithm from the TLS handshake message traces, incorporating custom-made RegEx expressions in our extraction logic. The extraction process looks into phrases like “Negotiated TLS1.3 group” and “NamedGroup” within the “ServerHello” message and captures the associated algorithm from the TLS handshake message traces.

II-C Entity Mapping and Firmographic Data 

Next, we map the scanned IP addresses to entities to perform entity-level analyses. The entity mapping process maps the entity IDs corresponding to the IP addresses or domains, where each entity is a real-world organization. The mapping process relies on the use of an AI-powered asset mapping and attribution engine called ‘GIA’. More details on the entity mapping process and GIA are available here [ 13 ] . We collect firmographic data (i.e., revenue and employee count) from our service providers. We also leverage the digital metrics data (e.g., IPv4 count and distinct TLS-enabled host count known as ’SSL_Active_Count’) from different internal data pipelines.

Next, we discuss the main analyses on the assessment of PQC adoption status on the selected protocols. We divide the discussion into two broad sections: server-level analysis III and entity-level analysis IV .

## III Server-Level PQC Readiness Analysis

This section provides details of the server-level PQC status. We divide the analyses into several subsections: 1) PQC KEX proportions per service, and 2) Proportions of all observed KEX algorithm variants.

III-A PQC KEX Proportions Per Service 

Out of the total 70,000 scanned IPv4 targets, there are a total of 5,517 (7.89%) connections that were unsuccessful. The unsuccessful connections are mainly because of two main reasons: connection refused by the server , and connection timed out . We exclude the unsuccessful connections, and all the subsequent analyses are based on the successful connections. Table I presents the proportions of PQC and Non-PQC supported IPs during TLS1.3 handshake per service for the successful connections only. We observed that HTTPS has the highest number of PQC-supported IPs, which is 816 out of 8960, meaning 9.1% of the HTTPS target IPs were PQC supported. The same proportion of PQC-supported IPs for the other services is as follows: LDAPS (7.4%), IMAP-SSL (0.64%), POP3-SSL (0.51%), SMTPS (0.45%), TELNETS (0.15%), and RDP (0.01%). Thus, except for HTTPS and LDAPS, we see that a very few of those scanned IPs were supporting PQC, specifically for TELNETS (13 out of 8486 successful connections) and RDP (1 out of 8602 successful connections).

TABLE I : Proportions of IPs supporting PQC and Non-PQC algorithm during TLS handshake. 

Service 

PQC (%) 

Non-PQC (%) 

HTTPS 

9.11 

90.89 

LDAPS 

7.39 

92.61 

IMAP-SSL 

0.64 

99.36 

POP3-SSL 

0.51 

99.49 

SMTPS 

0.45 

99.55 

TELNETS 

0.15 

99.85 

RDP 

0.01 

99.99 

* 

percentages are out of successful connections per port. 

TABLE II : Observed Server-Level PQC KEX Algorithm Variants in TLS Handshake (All the Selected Ports Combined). 

KEX Algorithm Variants 

Count 
Percentage (%) 

ecdh_x25519 

31,807 
49.33 

secp256r1 

2,465 
3.82 

X25519MLKEM768 

1,674 
2.60 

secp384r1 

476 
0.74 

secp521r1 

204 
0.32 

ffdhe3072 

2 
0.0031 

TLS1.3 Not Supported 

27,855 
43.18 

Fig. 1 : Frequency histogram of percentage of PQC support per entity (selected services). 

III-B Proportions of all the observed key exchange algorithms 

Table II presents the proportion of all the different variants of key exchange algorithms, including both PQC and non-PQC variants, that we observed across all successful TLS1.3 handshake messages. The most dominant key share algorithm is the classical ecdh_x25519 algorithm, appearing around 49.3% of the total successful scans. The only PQC algorithm observed is hybrid X25519MLKEM768 , which appears 2.6% of the total number of successful connections (across all seven services). The other observed key share algorithms are secp256r1 , secp384r1 , and secp521r1 , and ffdhe3072 . The ffdhe3072 algorithm was found in two connections only. The remaining cases (43.2%) were returning ‘<NULL>’ in the algorithm field (means TLS1.3 not supported).

## IV Entity-Level PQC Adoption Analysis

As illustrated earlier, we perform an entity-join technique to map the scanned servers’ IP addresses to specific entities and perform a deduplication process to reduce any duplicate count on the entity-level.

TABLE III : Proportions of Entities Supporting PQC KEX on 1 or More IPs Per Service. 

Service 

PQC (%) 

Non-PQC (%) 

HTTPS 

11.04 

88.96 

LDAPS 

5.42 

94.58 

IMAP-SSL 

4.00 

96.00 

POP3-SSL 

3.03 

96.97 

SMTPS 

1.85 

98.15 

TELNETS 

1.75 

98.25 

RDP 

0.11 

99.89 

Fig. 2 : Entities sector-wise PQC adoption on port 443 (HTTPS servers). 

IV-A Entity-Level PQC Proportions 

In the collected data, we have 4,636 unique entities; among them, only 308 entities support PQC in 1 or more of their TLS-enabled IPs, and 4,328 entities do not support any of the PQC algorithm variants on those selected ports. The percentage of entities supporting the PQC algorithm ( X25519MLKEM768 ) in one or more IPs per service during TLS handshake is shown in Table III . In the service level, we see HTTPS has 11% entities supporting PQC, whereas LDAPS has around 5.4% PQC-supported entities. For services like IMAP-SSL and POP3-SSL, the percentage of entities supporting PQC is 4% and 3%, respectively. For the other services such as SMTPS, TELNETS, and RDP, this percentage of entities supporting PQC drops to <2%. Thus, our findings show that while HTTPS has >10% entities supporting PQC in one or more IPs, this proportion drops to 5% or less for the rest of the selected services.

As the number of IPs controlled by an entity may vary widely, the next research question that we explored is “what percentage of IPs per entity per service support PQC”. Figure 1 presents an analysis of the percentage of IPs per entity per service supporting PQC. This histogram provides a high-level view of how PQC adoption is distributed across different entities (i.e., organizations). For each graph, the X-axis represents the percentages of IPs per entity supporting PQC, and the Y-axis represents the number of entities on a Log10 scale.

From this analysis, we see across all services, there is a huge spike at the far left with <1% of IPs per entity supporting PQC on its TLS1.3 communication. This indicates that the vast majority of entities still have near-zero PQC support currently. There is a smaller, distinct spike at 100% in almost every protocol. This suggests a group of entities (likely security-concerned) that have converted their entire infrastructure to support PQC. Compared to legacy protocols like TELNETS or SMTPS, the HTTPS histogram shows much more activity in the middle ranges (10% - 40% of PQC support). This indicates that web traffic is seeing a more gradual, phased rollout of PQC than other services. LDAPS is the second service showing a similar growing PQC adoption pattern with some fewer numbers compared to HTTPS. Protocols like SMTPS and TELNETS show almost no partial adoption.

IV-B Sector-Wise PQC Adoption

[节选到此，后续正文见来源 URL]

## V PQC Adoption Rate for Cloudflare-Hosted Domains and IPs

Cloudflare continuously updates its PQC adoption across both hosted domains (HTTPS requests) and origin servers [ 14 ] . At the time of writing this paper, the PQC adoption rate for HTTPS requests is 57.3% (human traffic) and 7.4% for origin-servers. We conducted a similar analysis for only Cloudflare-hosted IP addresses and domains. For domains (HTTPS requests), we collect 11,979 distinct Cloudflare-hosted top-level domains from GROMA, and specify the server name identification flag ‘-servername’ in the openssl command. We find that out of 11,979 domain scans, 9,297 times it appeared the PQC algorithm (i.e., X25519MLKEM768), 1070 times ecdh_x25519, and for the remaining cases, a few other algorithms, including ‘<NULL>’ . Thus, at the domain-level, we find 83.6% of the Cloudflare-hosted domains (HTTPS requests) are PQC enabled, whereas 16.4% were non-PQC domains. We perform a second scan on 11048 unique Cloudflare-hosted IPs, and we find the PQC algorithm (X25519MLKEM768) in 437 target IPs , ‘<NULL>’ in 10385 IPs, and ecdh_x25519 in 3 target IPs. Thus, the percentages of Cloudflare-hosted origin-server IPs supporting PQC are roughly 4%, and non-PQC is 96%. This is somewhat similar to what Cloudflare Radar is presenting [ 14 ] .

## VI Conclusions

This work presents a comprehensive, multi-dimensional analysis of post-quantum cryptography (PQC) adoption over TLS across seven critical network protocols. Using a localized scanning methodology targeting 10,000 IP addresses per service, our empirical findings reveal that while HTTPS consistently exhibits an origin-server PQC adoption rate of approximately 9%, deployment across the remaining six protocols remains critically low at less than 5%. Our organizational analysis uncovers a nuanced relationship between entity scale and PQC readiness: while larger enterprises leverage expansive budgets and dedicated engineering teams to initiate deployment, the inherent complexity of massive network infrastructures introduces significant friction to achieving a 100% PQC rollout. Consequently, our analysis captures an active, gradual rollout phase wherein organizations systematically deploy PQC across isolated, highly specific subsets of their total IP space rather than executing immediate enterprise-wide migrations. Finally, by cross-validating our domain-level data against public Cloudflare Radar telemetry, we confirm the baseline consistency and representativeness of our findings. Ultimately, this study provides a vital empirical benchmark for early-stage PQC readiness in TLS, highlighting both infrastructure constraints and organizational hurdles that must be cleared before realizing a fully post-quantum-secure internet.

## Provenance

- Title: Empirical Assessment of Post-Quantum Cryptography Adoption Status in TLS
- Authors: Md Ariful Haque; Sander Vinberg; Ben Edwards; João Cruz
- Publication date: 2026-11-06
- arXiv: 2611.09707v1
- URL: https://arxiv.org/abs/2611.09707v1
- License evidence: https://arxiv.org/html/2611.09707v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
