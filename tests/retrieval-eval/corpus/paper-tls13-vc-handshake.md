## Abstract

The paper presents a step forward in the design and implementation of a Transport Layer Security (TLS) handshake protocol that enables the use of Verifiable Credential (VC) while maintaining full compliance with RFC-8446 and preserving all the security features of TLS 1.3. The improvement over our previous work lies in the handshake design, which now only uses messages already defined for TLS 1.3. The design has an incredibly positive impact on the implementation, as we made minimal changes to the OpenSSL library and relied mostly on a novel external provider to handle VC and Decentralized IDentifier (DID) related operations. The experimental results prove the feasibility of the design and show comparable performance to the original solution based on Public Key Infrastructure (PKI) and X.509 certificates. These results pave the way for the adoption of Self-Sovereign Identity in large-scale Internet of Things (IoT) systems, with a clear benefit in terms of reducing the cost of identity management.

## III Transport Layer Security

The TLS protocol [ 11 ] is meant to establish a secure communication channel between a client and a server over the Internet. The secure channel provides server (and optionally client) authentication, confidentiality and integrity of messages in transit.

III-A Original handshake 

The TLS 1.3 handshake protocol establishes the secure channel by exchanging the messages shown in Fig. 1(a) .
Upon the handshake, client and server negotiate cryptographic parameters through the exchange of ClientHello and ServerHello messages. Those parameters are the symmetric cipher and hash algorithm used to ensure confidentiality and integrity, respectively.
The client and the server generate a secret by using ephemeral Diffie–Hellman (EDH) key exchange and use the HMAC-based Extract-and-Expand Key Derivation Function (HKDF) algorithm with the negotiated hash algorithm to derive the session keys from the secret.
Then, the server authenticates with the client by sending the Certificate message containing the certificate chain (Root CA certificate excluded), and the CertificateVerify message which is the signature over all the exchanged messages computed with its private key. Finally, the server sends the Finished message to ensure the integrity of the handshake. It calculates a Hash-Based Message Authentication Code (HMAC) of all the messages exchanged, employing the negotiated hash algorithm, and a Message Authentication Code (MAC) key derived from the session key.
The client verifies the validity of the certificate chain, the signature in the CertificateVerify message to check the identity of the server and the HMAC contained in the Finished message.
The server can request client authentication by sending the CertificateRequest message. The client authenticates with the server in the same way.

(a) 

(b) 

Fig. 1 : Flow of messages in (a) the original TLS 1.3 handshake protocol and (b) the TLS 1.3 handshake protocol with VC certificate type. 

(a) 

(b) 

Fig. 2 : Flow of messages in (a) a hybrid handshake where the client uses an X.509 certificate type and the server a VC certificate type and (b) a fallback to the original TLS 1.3 handshake protocol. 

III-B Handshake with VC 

Our main objectives are to ( i ) extend the protocol to allow a server (and optionally a client) to authenticate with the peer using VCs, ( ii ) preserve the interoperability with X.509 public key certificates, i.e. support hybrid handshake with X.509 certificates and VCs and fallback to the original handshake, and ( iii ) retain all the security features of TLS 1.3.

[节选到此，后续正文见来源 URL]

## IV Security and Privacy Analysis

IV-A Security 

The TLS handshake protocol with VC certificate type maintains the same security features of the original handshake, as the design remains the same. The only addition is the did_methods extension. When the extension is sent in the ClientHello message, it benefits from the integrity and authentication properties. When it is sent in the CertificateRequest message, it benefits also from confidentiality.

Most of the security discussion on our design focuses on the interaction with the DLT node for peer authentication. In the case of a DID resolution performed in clear, an active man-in-the-middle (MiTM) could impersonate the DLT node, forge a DID document containing the authenticating endpoint’s DID, associate it with a key pair that he owns, and then return it to the DID resolver. Thus, the attacker is able to compute a valid CertificateVerify message by possessing the long term private key. In practice, the MiTM attacker breaks in transit the immutability feature of the DLT ( i.e. , the RoT for identity public keys). To mitigate this risk, an endpoint can establish a secure channel towards the DLT node, either through the Internet Protocol Security (IPSec) [ 21 , 22 , 23 ] or TLS. They both provide authentication of the node and integrity and confidentiality of the data exchanged, but they come with an additional overhead. However, there are some differences among the two approaches.

An IPSec channel works at network layer, and it is established before the TLS handshake takes place and can be reused until it expires. The moment the endpoint performs the DID Resolve, the messages are immediately ciphered and exchanged. An IPSec channel can only be established in case of full control of a DLT node, because additional software must be installed on it. In the case of IoT systems we consider the DLT nodes to be internal to the system and so under full control of the administrator. IPSec employs the Internet Key Exchange (IKE) [ 22 ] protocol to authenticate the parties. In IKE authentication must be mutual. One option could be the usage of X.509 certificates, but it is not convenient because all the devices in the system should have an X.509 certificate and so they can directly run the original TLS 1.3 handshake protocol, making VCs worthless. Raw Public Keys (RPKs) [ 16 ] represents a better option for authentication in this case. Every IoT node must save locally the public key of each DLT node and each DLT node must save locally the key of

[节选到此，后续正文见来源 URL]

## V Implementation in OpenSSL

We have implemented the design presented in section III-B in OpenSSL, a globally adopted open source cryptographic library, to experimentally evaluate it. OpenSSL is mainly written in C language and consists of two sub-libraries: ssl that implements the TLS protocol and crypto that supplies a wide variety of cryptographic operations. Internally, crypto relies on loadable modules, called providers, that implement all the cryptographic logic.

The main implementation goal is to minimize the changes to the OpenSSL sub-libraries to make smoother the contribution of the code upstream. In the end, our implementation consists of slight modifications to the ssl module and no changes at all to the crypto library.

In ssl module we added the functions to construct and process the did_methods extension, and the VC certificate type for the client_certificate_type and server_certificate_type extensions.

In crypto , we treated the functions to deal with DIDs and VCs as cryptographic operations. We designed and implemented the ssi provider to supply these functions to OpenSSL and use them in the TLS handshake protocol. To leave the crypto library unchanged, we mapped these functionalities into four existing operations:

• 

OSSL_OP_KEYMGMT : manages the VC and DID document of an endpoint as an asymmetric key pair. The asymmetric key pair contains the VC in the public part and the DID document plus the identity private key as the private part.

• 

OSSL_OP_ENCODER : to encode VCs and DID documents either in PEM or DER format;

• 

OSSL_OP_DECODER : to decode VCs and DID documents from PEM or DER format;

• 

OSSL_OP_SIGNATURE : to construct and process the CertificateVerify message;

Fig. 3 shows the architecture of our overall solution.
The implementation of the ssi provider operations relies on the identity-cbindings library. We developed the identity-cbindings library as a wrapper of the IOTA Identity library [ 24 ] . The IOTA Identity library provides DID and VC-related functionalities in accordance to W3C specifications and the iota method to work with the IOTA Tangle [ 25 ] . The purpose of the wrapper is to provide the ssi provider with C language interfaces to communicate with the IOTA Identity library, which is written in Rust language.

Fig. 3 : The high-level architecture of the overall solution. 

Before running the TLS handshake, both endpoints generate their self-sovereign identity by executing the OpenSSL genpkey application with the VC option set. This application allows an endpoint to generate through our ssi provider the identity key pair, a DID document and a VC calling the OSSL_OP_KEYMGMT operation. Then, it encodes these identity components in PEM format through the OSSL_OP_ENCODING operation.

The client and the server run the s_client and s_server applications respectively to start the TLS handshake. Both applications use the same cryptographic operations of the ssi provider. At the beginning, these two applications load their identity and invoke the OSSL_OP_DECODING operation to decode them from PEM format and store them in IOTA Identity structures.

During the TLS handshake, the endpoint invokes the OSSL_OP_ENCODING to encode the VC in DER format and place it in the Certificate message, and the OSSL_OP_SIGNATURE to sign the CertificateVerify message with IOTA identity cryptographic functions.
The peer processes the Certificate and CertificateVerify messages by calling, respectively, the OSSL_OP_DECODER operation to decode the VC received from the peer and store it in IOTA Identity structures, and the OSSL_OP_SIGNATURE operation to verify the peer’s identity as in section III-B .

The open source implementation is available in [ 26 , 27 , 28 ] .

## VII Conclusion and Future Work

To support and facilitate the adoption of SSI in large-scale IoT systems, we have taken a step forward in the design and implementation of a TLS 1.3 handshake protocol that enables the use of VCs while maintaining full compliance with RFC-8446 and preserving all the security features of TLS 1.3.
The improvement over our previous work lies in the handshake design, which now only uses messages already defined for TLS 1.3 and a new extension. The design has an incredibly positive impact on the implementation, as we made minimal changes to the OpenSSL library and relied mostly on our external ssi provider to handle VC and DID-related operations.
Furthermore, the experimental results prove the feasibility of our design and show comparable performance to the original solution based on PKI and X.509 certificates. These results pave the way for the adoption of SSI in large-scale IoT systems, with a clear benefit in terms of reducing the cost of identity management. Future work will focus on further optimizing the implementation to further improve performance.

## Provenance

- Title: An Efficient TLS 1.3 Handshake Protocol with VC Certificate Type
- Authors: Leonardo Perugini; Andrea Vesco
- Publication date: 2024-07-17
- arXiv: 2407.12536v3
- URL: https://arxiv.org/abs/2407.12536v3
- License evidence: https://arxiv.org/html/2407.12536v3 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
