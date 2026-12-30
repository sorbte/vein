## Abstract

Manually generating access control policies from an organization's high-level requirement specifications poses significant challenges. It requires laborious efforts to sift through multiple documents containing such specifications and translate their access requirements into access control policies. Also, the complexities and ambiguities of these specifications often result in errors by system administrators during the translation process, leading to data breaches. However, the automated policy generation frameworks designed to help administrators in this process are unreliable due to limitations, such as the lack of domain adaptation. Therefore, to improve the reliability of access control policy generation, we propose RAGent, a novel retrieval-based access control policy generation framework based on language models. RAGent identifies access requirements from high-level requirement specifications with an average state-of-the-art F1 score of 87.9%. Through retrieval augmented generation, RAGent then translates the identified access requirements into access control policies with an F1 score of 77.9%. Unlike existing frameworks, RAGent generates policies with complex components like purposes and conditions, in addition to subjects, actions, and resources. Moreover, RAGent automatically verifies the generated policies and iteratively refines them through a novel verification-refinement mechanism, further improving the reliability of the process by 3%, reaching the F1 score of 80.6%. We also introduce three annotated datasets for developing access control policy generation frameworks in the future, addressing the data scarcity of the domain.

## 3 RAGent

Figure 1: High-level architecture of RAGent. Step 1 : Pre-processing. Step 2 : NLACP identification. Step 3 : Retrieving information relevant to generating the access control policy of the NLACP. Step 4 : Generating access control policy using the retrieved information. Step 4.1 : Post-processing the generated policy. Step 5 : Access control policy verification that allows the correctly generated policies to apply to the system and provides feedback if the generated policy is found incorrect. Step 6 : Iteratively refine the generated policy using the verification feedback.

The main objective of RAGent, is to improve the reliability of the access control policy generation process.
It utilizes transformer-based LMs to generate access control policies in six steps, as shown in Figure 1 .

1. 

Step 1: Pre-processing

2. 

Step 2: NLACP Identification

3. 

Step 3: Information Retrieval

4. 

Step 4: Access Control Policy Generation

(a) 

Step 4.1 Post-processing

5. 

Step 5: Access Control Policy Verification

6. 

Step 6: Iterative Refinement

According to Figure 1 , the input to RAGent is the organization’s high-level requirement specification document (i.e., input document) written by a security expert in NL.
In this research, we assume that the input document does not contain any requirement conflicts, similar to previous research [ 50 , 80 , 52 , 70 ] .
First, RAGent pre-processes the sentences of the input document.
Then, RAGent classifies the pre-processed sentences to identify NLACPs in the second step.
Once an NLACP is identified, in the third step, RAGent retrieves organization-specific information relevant to translating the identified NLACP into an access control policy.
This information will be combined with the NLACP and fed to the policy generation module in the fourth step to generate its access control policy containing ACRs with five policy components (i.e., subjects, actions, resources, purposes, and conditions) and their rule decisions (i.e., allow or deny) through RAG.
RAGent generates the access control policy as a structured representation of the NLACP [ 16 ] .
By translating the NLACP into a structured representation rather than utilizing a standard access control language, RAGent becomes universally applicable.
It enables any organization, regardless of the language utilized in their authorization system, to use RAGent, and seamlessly transform the generated representation into their specific access control language.
Then, RAGent post-processes the generated policy to ensure that it only contains policy components that align with the authorization system.

After generating the access control policy, it is verified in the fifth step using a novel policy verification technique to decide whether or not it is correct.
If the generated access control policy is verified as correct, it can be applied to the authorization system.
On the other hand, if the policy is verified as incorrect, the verifier provides the reason (i.e., error type) for it being incorrect as feedback.
In that case, as shown in Figure 1 , the feedback is used to address the identified error(s) iteratively and generate the correct refined policy within iterations.
If the policy is still incorrect even after rounds, it will be sent to the administrator with feedback
for the manual refinement.
This helps administrators easily find erroneous ACRs and refine them before adding them to the authorization system.

3.1 Step 1: Pre-processing

Once a high-level requirement specification document is provided as the input, RAGent first pre-processes
it by segmenting its paragraphs.
Then, RAGent performs coreference resolution on those paragraphs, which has rarely been performed in existing policy generation frameworks [ 50 , 72 ] .

[节选到此，后续正文见来源 URL]

## 5 Evaluation and Results

5.1 Evaluation

After training the components of RAGent, as described in Section 3 , we evaluate their reliability using the F1 score (i.e., the harmonic mean of the precision and recall [ 41 ] ).
Particularly, we evaluate the RAGent’s NLACP identification (Section 5.2.1 ) and access control policy generation (with iterative refinement) (Section 5.2.2 ) performance on each document-fold and the test set of the “Overall” dataset (Table 2 ).
Moreover, we evaluate the RAGent’s reliability in access control policy verification (Section 5.2.3 ) using the access control policy verification dataset (Section 4.2 ).

5.2 Experiment Results

This section presents evaluation results of RAGent and compares them with the existing frameworks [ 72 , 71 , 49 , 80 , 52 , 50 ] .

Table 3: The NLACP identification performance of RAGent in terms of F1 score compared with the existing access control policy generation frameworks. N/R indicates that the results were not reported in the respective paper. 

Framework 

T2P 

ACRE 

IBM 

CACP 

CC 

Average 

Overall 

ACRE [ 72 , 70 , 71 ] 

N/R 

N/R 

N/R 

N/R 

N/R 

72% 

- 

Narouei et al. [ 49 ] 

74.8% 

83.4% 

84.4% 

72.0% 

73.1% 

77.5% 

- 

Xia et al. [ 80 ] 

95.7% 

82.2% 

77.5% 

89.8% 

78.5% 

84.7% 

- 

RAGent 

95.2% 

91.1% 

80.0% 

93.2 % 

79.6% 

87.9% 

91.9% 

Table 4: The access control policy component extraction performance of RAGent in terms of the F1 score compared with the existing frameworks. ⋄ Extracts subjects, actions, and resources. ⋆ Extracts access decisions, subjects, actions, resources, purposes, and conditions. † With iterative refinement.

Framework 

T2P 

ACRE 

IBM 

CACP 

CC 

Average 

Overall 

Narouei et al. [ 49 , 52 , 50 ] ⋄ 

12.4% 

16.3% 

16.8% 

26.6% 

12.6% 

16.9% 

- 

Xia et al. [ 80 ] ⋄ 

48.2% 

34.8% 

44.7% 

50.9% 

29.2% 

41.6% 

- 

RAGent (SAR) ⋄ 

87.8% 

72.4% 

87.1% 

87.4% 

73.0% 

81.5% 

- 

RAGent (DSARCP) ⋆† 

87.0% 

73.0% 

86.2% 

86.9 % 

70.4% 

80.7% 

85.2% 

Table 5: The access control rule generation performance of RAGent in terms of F1 score, based on its ability to generate correct ACRs from NLACPs. 

Framework 

T2P 

ACRE 

IBM 

CACP 

CC 

Average 

Overall 

RAGent 

85.3% 

69.4% 

84.9% 

81.2% 

70.5% 

78.3% 

80.6% 

Table 6: The performance of the verifier in identifying correct and incorrect policies. ACR, D, S, A, R, C, and P denote access control rule, decision, subject, action, resource, condition, and purpose, respectively. 

Metric 

Correct 

Incorrect 
Missing 

D 

S 

A 

R 

P 

C 

ACR 

S 

R 

P 

C 

F1 score 

99% 

100% 

99% 

90% 

100% 

100% 

95% 

93% 

83% 

99% 

Accuracy 

F1 Macro 

F1 Weighted 

5.2.1 NLACP Identification

[节选到此，后续正文见来源 URL]

## 6 Discussion

We propose a novel retrieval-based access control policy generation framework, RAGent as shown in Figure 1 , innovatively adapting pre-trained open-source LMs to the access control policy generation domain.
To the best of our knowledge, this is the first framework that utilizes LMs in identifying NLACPs, translating them into access control policies through RAG, and finally, verifying and refining the generated policies automatically using our novel iterative verification-refinement mechanism.
Our evaluation suggests that RAGent outperforms all the existing state-of-the-art policy generation frameworks (by 3.2% in NLACP identification and by 39.1% in access control policy component extraction),
significantly improving the reliability of access control policy generation [ 51 , 80 , 70 , 72 , 50 , 52 ] .
In this section, we discuss those evaluation results to understand why RAGent performs better than existing frameworks and why it is vital in access control policy generation.

NLACP Identification. 
The superior results attained by RAGent in NLACP identification (average F1 score of 87.9%) according to Table 3 suggest that it identifies access requirements buried in high-level requirement specification documents better than the existing frameworks.
Therefore, compared to the existing frameworks, the probability of access control failures due to missing policies will be reduced [ 70 , 71 , 72 , 50 , 52 , 49 , 80 , 81 ] .
This improvement is mainly due to the capability of RAGent’s BERT-based NLACP identification module to learn language representations [ 20 ] .
As a bi-directional LM, BERT attends tokens from both sides of a given token with its “self-attention” mechanism [ 20 ] , learning to incorporate context from each word of the sentences when classifying them [ 60 ] .
Consequently, BERT can identify NLACPs more accurately compared to other traditional ML techniques used in existing frameworks, such as SVM and k-NN [ 72 , 70 , 69 , 71 , 49 ] , improving the reliability of RAGent.

[节选到此，后续正文见来源 URL]

## 7 Conclusion and Future Works

In this research, we propose RAGent, a retrieval-based access control policy generation framework.
It is designed to help system administrators reliably generate access control policies from high-level requirement specification documents, reducing human errors.
Utilizing “small” open-source transformer-based LMs, RAGent enables its efficient and local deployment within the organization, ensuring the confidentiality of the access control policy generation process.
In contrast to existing frameworks, RAGent identifies and translates complex access control requirements containing multiple ACRs with even intricate components like purposes and conditions, in addition to subjects, actions, and resources.
We showed that incorporating organization-specific information like subjects and resources pre-defined in the organization provides essential contextual information in policy generation, improving RAGent’s reliability significantly.
We further demonstrate RAGent’s ability to successfully extract hidden ACRs from NLACPs and generate access control policies by incorporating the access decisions of each ACR through a real-world application.
More importantly, RAGent introduces a novel iterative verification-refinement mechanism to correct its incorrect generations automatically.
While it bridges a significant gap in existing access control policy generation frameworks, it also improves the correctness of the generated policies and, in turn, improves their quality [ 9 ] .
Finally, if the automatic refinement fails, RAGent provides feedback to administrators, helping them to refine incorrect policies manually.
Additionally, we also release the annotated datasets used to train and evaluate RAGent, addressing the data scarcity in the domain [ 52 , 80 ] .

As future works, we will first improve the feedback that RAGent provides to the administrator, providing information such as instructions to refine the incorrect policy [ 82 ] .
To this end, we plan to design the feedback according to explainable security (XSec) concepts [ 76 ] , involving system administrators through user studies [ 64 , 28 ] .

Secondly, we will develop a usable policy configuration interface according to Nielsen’s usability quality components [ 55 ] to present the policy generation framework to administrators.
Subsequently, we will use contextual design [ 28 ] to involve system administrators to improve its usability further iteratively [ 64 ] .
Then, we will empirically evaluate the usability and reliability of our access control policy generation tool through lab study, allowing the participants to perform policy generation tasks using the tool [ 10 , 11 ] .
Finally, we will evaluate their subjective satisfaction with our tool using standard evaluation instruments such as the System Usability Scale (SUS) [ 12 ] or Post-Study System Usability Questionnaire (PSSUQ) [ 23 ] .

## Provenance

- Title: RAGent: Retrieval-based Access Control Policy Generation
- Authors: Sakuna Harinda Jayasundara; Nalin Asanka Gamagedara Arachchilage; Giovanni Russello
- Publication date: 2024-09-08
- arXiv: 2409.07489v2
- URL: https://arxiv.org/abs/2409.07489v2
- License evidence: https://arxiv.org/html/2409.07489v2 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
