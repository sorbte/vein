## Abstract

Transport Layer Security (TLS) protocol is a cryptographic protocol designed to secure communication over the internet. The TLS protocol has become a fundamental in secure communication, most commonly used for securing web browsing sessions. In this work, we investigate the TLSNotary protocol, which aim to enable the Client to obtain proof of provenance for data from TLS session, while getting as much as possible from the TLS security properties. To achieve such proofs without any Server-side adjustments or permissions, the power of secure multi-party computation (MPC) together with zero knowledge proofs is used to extend the standard TLS Protocol. To make the compliacted landscape of MPC as comprehensible as possible we first introduce the cryptographic primitives required to understand the TLSNotary protocol and go through standard TLS protocol. Finally, we look at the TLSNotary protocol in detail.

## 3 Introduction to Transport Layer Security

Transport Layer Security (TLS) is a cryptographic protocol designed to secure communication over networks, most commonly used for securing web browsing sessions.
It has evolved from its predecessor, the Secure Sockets Layer (SSL).
While SSL 3.0 was the first widely deployed version but was later found to have significant vulnerabilities.
TLS 1.0 was introduced in 1999 as an upgrade to SSL 3.0, addressing some of its security flaws.
It was followed by TLS 1.1 in 2006, offering further improvements.
However, it wasn’t until TLS 1.2, released in 2008, that significant strides were made in security.
TLS 1.2 introduced stronger cryptographic algorithms, enhanced the handshake process, and mitigated known attacks.
It is widely regarded as secure and is the recommended standard for secure communication on the internet.
The latest version, TLS 1.3, released in 2018, builds upon TLS 1.2 by further improving security and performance, reducing handshake latency, and removing outdated cryptographic algorithms.
TLS provides privacy and data integrity between communicating parties by encrypting the data transmitted between them.
A secure connection between a Client and a Server is established, ensuring that data exchanged between them cannot be intercepted or tampered with by malicious third parties.
As stated in the original documentation of TLS 1.3 [ Res18 ] 

”The primary goal of TLS is to provide a secure channel between two communicating peers; the only requirement from the underlying transport is a reliable, in-order data stream. Specifically, the secure channel should provide the following properties:

• 

Authentication : The Server side of the channel is always authenticated; the Client side is optionally authenticated. Authentication can happen via asymmetric cryptography (e.g., RSA, the Elliptic Curve Digital Signature Algorithm (ECDSA)), or the Edwards-Curve Digital Signature Algorithm (EdDSA) or a symmetric pre-shared key (PSK).

• 

Confidentiality : Data sent over the channel after establishment is only visible to the endpoints. TLS does not hide the length of the data it transmits, though endpoints are able to pad TLS records in order to obscure lengths and improve protection against traffic analysis techniques.

• 

Integrity : Data sent over the channel after establishment cannot be modified by attackers without detection.”

3.1 TLS Handshake

[节选到此，后续正文见来源 URL]

## 4 TLSNotary

4.1 Overview

The main motivation behind the TLSNotary protocol is to allow the Client to securely and simply confirm the authenticity of its data, obtained in secured connections to the Server, to an external party.
Since this entity is responsible for verifying the provenance of the data, it is called a Verifier in the TLSNotary protocol.
One way this can be accomplished is by having the Verifier and Client connect together over a 3P-TLS connection and then using multi-party computation (MPC) protocols to jointly prepare the proof of authenticity and verify it.
However, since the MPC phase does not reveal anything about plaintext data of the TLS session it is possible to outsource the MPC phase to the another party – trusted Notary.
The Notary can sign (notarize) the data without seeing the plaintext, acting as a third party in the 3P-TLS protocol.
Then Client can further redact the notarized data in the selective disclosure phase and finally pass it to the Verifier just for the verification of the notarized data.
This is the second way in which the TLSNotary objective can be achieved.
The data signed that way is reusable (can be shared with multiple Verifiers) and portable as there is no need to share any encrypted or decrypted data with Verifier, just a notarized proof.
The important downside is that the Verifier must absolutely trust the Notary to accept the signed proof.
In both cases the Notary (or Verifier) is not man-in-the-middle.
From the Server’s perspective, the connection with the Client is a standard communication over TLS, and the Notary remains transparent to the Server.
Regardless of the choice of scenario, the TLSNotary protocol is divided into three phases

1. 

Client connects with Server over TLS, while Notary (or Verifier) participates in this connection – jointly operates TLS without seeing data requested by Client in plain text.
Notary (or Verifier) joining Client-Server TLS session does not disrupt it and does not lower its security level due to the multi-party computation (MPC) protocols used

2. 

Client selectively prove the authenticity of arbitrary parts of the data to the Notary.
This phase is called selective disclosure (SD).
Client can redact sensitive data before showing it to Verifier or use ZK Proofs of notarized transcripts to prove properties of the data without revealing the data itself.

3. 

Verifier validates the proof from Client and is able to make claims about it in data verification (DV) phase.
The data origin can be verified inspecting the Server certificate.

Figure 10: Schematic workflow of the TLSNotary protocol after the Client and Notary connect with the Server using MPC. Diagram used courtesy of TLSNotary Team [ TLS21 ] , with notation and graphics adjustments by authors of this document. 

4.2 Use Cases and TLS Support

TLSNotary currently supports TLS 1.2.
TLS 1.3 support is supposed to be added in 2024.
Some of the use cases of the protocol include

• 

Prove you have access to an account on a web platform

• 

Prove a website showed specific content on a certain date

• 

Prove you have private information about yourself (address, birth date, health, etc.)

• 

Prove you have received a money transfer using your online banking account without revealing your login credentials or sensitive financial information

• 

Prove you received a private message from someone

4.3 Protocol interface

The TLSNotary protocol operates in three main phases enabling secure and verifiable data exchange between a Client, Server, and Notary.
This overview provides a detailed examination of each phase: MPC-TLS, Selective Disclosure and Data Verification.
We particularly emphasize the heart of the protocol which is Phase 1: MPC-TLS.
It includes a subsection 4.3.2 dedicated to the notarization process when MPC protocol involves the Notary.
We refer to the Notarization as Phase 1.5 to highlight its integral role in the MPC-TLS process.

4.3.1 Phase 1: MPC-TLS

During the MPC-TLS phase Client and the Notary run an MPC protocol enabling the Client to connect to, and exchange data with, a TLS-enabled Server.

[节选到此，后续正文见来源 URL]

## 5 Summary

This paper presents a comprehensive review of the TLSNotary protocol, a novel approach for providing proof of data authenticity in TLS sessions without compromising privacy or security.
The protocol leverages multi-party computation (MPC) techniques, particularly the DEAP (Dual Execution with Asymmetric Privacy) protocol, to enable a Client to prove the provenance of data obtained from a TLS session to a third-party Verifier.
The paper details the cryptographic primitives underlying TLSNotary, provides an overview of TLS, and thoroughly examines the three phases of the TLSNotary protocol: MPC-TLS with Notarization, Selective Disclosure and Data Verification.

The analysis reveals that TLSNotary offers a robust solution for secure and private data attestation, addressing a critical need in today’s digital landscape.
However, the protocol’s complexity and the rapidly evolving nature of cryptographic standards present both challenges and opportunities for further research and development.

As the field of secure computation continues to advance, it becomes increasingly important to contextualize TLSNotary within the broader ecosystem of TLS attestation frameworks.
Future research should therefore focus on comparative analyses of various approaches, including other MPC-TLS architectures (e.g., zkPass, DECO, PADO), proxy architectures (e.g., Reclaim, Janus), and Trusted Execution Environments (e.g., Clique).
Such studies would provide valuable insights into the relative strengths and limitations of each method, helping to guide future developments in the field.

Moreover the paper’s detailed examination of DEAP highlights its potential for optimization both in the areas of Leaky MPC and Interactive ZK protocols.
This, coupled with the need to extend TLSNotary to support evolving standards like TLS 1.3, opens up significant avenues for performance enhancements and expanded applicability.

Finally, while the paper demonstrates the theoretical soundness of TLSNotary, practical implementation and real-world adoption remain areas ripe for exploration.
Future practical work should focus on developing more efficient selective disclosure mechanisms, exploring applications, and conducting thorough analyses of scalability and performance in comparison to other attestation frameworks.

## Provenance

- Title: A Comprehensive Review of TLSNotary Protocol
- Authors: Maciej Kalka; Marek Kirejczyk
- Publication date: 2024-09-26
- arXiv: 2409.17670v2
- URL: https://arxiv.org/abs/2409.17670v2
- License evidence: https://arxiv.org/html/2409.17670v2 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
