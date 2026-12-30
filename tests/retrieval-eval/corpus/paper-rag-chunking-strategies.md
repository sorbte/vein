## Abstract

Retrieval-augmented generation (RAG) has become a transformative approach for enhancing large language models (LLMs) by grounding their outputs in external knowledge sources. Yet, a critical question persists: how can vast volumes of external knowledge be managed effectively within the input constraints of LLMs? Traditional methods address this by chunking external documents into smaller, fixed-size segments. While this approach alleviates input limitations, it often fragments context, resulting in incomplete retrieval and diminished coherence in generation. To overcome these shortcomings, two advanced techniques, late chunking and contextual retrieval, have been introduced, both aiming to preserve global context. Despite their potential, their comparative strengths and limitations remain unclear. This study presents a rigorous analysis of late chunking and contextual retrieval, evaluating their effectiveness and efficiency in optimizing RAG systems. Our results indicate that contextual retrieval preserves semantic coherence more effectively but requires greater computational resources. In contrast, late chunking offers higher efficiency but tends to sacrifice relevance and completeness.

## 3 Methodology

To guide our study, we define the following research questions (RQs), aimed at evaluating different strategies for chunking and retrieval in RAG systems:

• 

RQ#1 : Compares the effectiveness of early versus late chunking strategies, utilizing different text segmenters and embedding models to evaluate their impact on retrieval accuracy and downstream performance in RAG systems.

• 

RQ#2 : Compares the effectiveness of contextual retrieval versus traditional early chunking strategies, utilizing different text segmenters and embedding models to evaluate their impact on retrieval accuracy and downstream performance in RAG systems.

3.1 RQ#1: Early or Late Chunking?

In this workflow, the main architectural modification compared to the standard RAG lies in the document embedding process Figure 1 . Specifically, we experiment with various embedding models to encode document chunks, tailoring them to align with the early and late chunking strategies under evaluation. This adjustment allows us to explore how different embedding techniques influence the retrieval quality and, subsequently, the overall performance of the RAG system. Additionally, we test dynamic segmenting models to further refine the chunking process, providing an adaptive mechanism that adjusts chunk sizes based on content characteristics. By evaluating the impact of these dynamic segmenting models, we aim to improve the overall retrieval efficiency and response generation within the RAG framework.

Early Chunking.

Documents are segmented into text chunks, and each chunk is processed by the embedding model. The model generates token-level embeddings for each chunk, which are subsequently aggregated using mean pooling to produce a single embedding per chunk.

Late Chunking.

Late chunking [ 9 ] defers the chunking process. As shown in Figure 1 , instead of segmenting the document initially, the entire document is first embedded at the token level. The resulting token embeddings are then segmented into chunks, and mean pooling is applied to each chunk to generate the final embeddings. This approach preserves the full contextual information within the document, potentially leading to superior results across various retrieval tasks. It is adaptable to a wide range of long-context embedding models and can be implemented without additional training.
The two approaches are tested with different embedding models.

Figure 1: Comparison of early chunking (left) and late chunking (right) approaches for processing long documents. In early chunking, the document is divided into chunks before embedding, with each chunk processed independently by the embedding model and then pooled. In contrast, late chunking processes the entire document to generate token embeddings first, using boundary cues to create chunk embeddings, which are subsequently pooled. 

3.2 RQ#2: Early or Contextual Chunking?

In this workflow, traditional retrieval is compared to Contextual Retrieval with Rank Fusion technique. This has been introduced by Anthropic in September 2024. 4 4 
4 

https://www.anthropic.com/news/contextual-retrieval 
Three steps are added to the Traditional RAG process: Contextualization, Rank Fusion, Reraking.

Contextualization.

Figure 2: Contextualization of each chunk is performed prior to embedding. The document is divided into chunks, and a prompt is used to query an LLM to generate contextual information from the document for each chunk. The context is prepended to the chunk, which is then processed by the embedding model to produce the final chunk embedding.

[节选到此，后续正文见来源 URL]

## 4 Experimental Setup

This study has focused on testing these techniques with open-source models. A particular focus was also given to resource usage, for real-world scenarios that lead towards the choice of the LLM for the question answering task to Microsoft’s Phi-3.5-mini-instruct , 6 6 
6 

https://huggingface.co/microsoft/Phi-3.5-mini-instruct quantized to 4 bits. [ 1 ] This language model is designed to operate efficiently in memory- and compute-constrained environments which is a crucial aspect of our work. The same language model has been used also to generate additional context to prepend to each chunk in the Contextual Retrieval Setup.

For what regards the embedding models these ones have been tested: Jina V3 [ 20 ] , Jina Colbert V2 [ 10 ] , Stella V5 and BGE-M3 [ 4 ] , all present in the MTEB [ 18 ] leaderboard (see Table 1 for more details).

Dataset and Hardware.

There are severe limitations in current datasets available for RAG systems evaluation. Many don’t include together the labels for retrieval quality evaluation and answers labels for the quality of the generation in a question answering system. In our system initial Retrieval performance has been tested on the NFCorpus [ 3 ] dataset, while the subsequent Generation performance in question answering has been conducted over MSMarco [ 2 ] .

Another important note for Contextual Retrieval ( RQ#2 ). The NFCorpus dataset is characterised by a long average document length. Here appear the first limitations of the Contextual Retrieval approach to RAG. For the intrinsic nature of this approach, the segmented chunks are enhanced with a generated context taken from the document, prompting an LLM for the task, leveraging the new advents of Instruction Learning. Chunks and documents are passed together in a formatted prompt to the model. When a document reaches long lengths, the VRAM of the GPU gets filled up quickly. For chunk contextualization, around 20GB of VRAM use can be reached, limiting batch dimensions for generation and slowing down the times needed for effective chunk contextualization.

[节选到此，后续正文见来源 URL]

## 5 Results and Analysis

5.1 Traditional Retrieval Versus ContextualRankFusion Retrieval

From the results in Table 2 , and especially focusing the attention on the best performing embedding model Jina-V3 , we show that Fixed-Window Chunking versus Semantic Chunking techniques do not differ much in terms of performance or not at all, while the first one being far easier implementable and faster than the second one. A more important finding underlines in the Rank Fusion technique. This technique shows improved results especially when chunks are enriched with additional context from the document. In this way, BM25 matches search terms in both segments and contexts, leading to very good results.
It is important to note that adding the final reranking step in the workflow is crucial to leverage this potential and see consistent improvements in the results.

Model 
CM 
RM 
NDCG@5 
MAP@5 
F1@5 
NDCG@10 
MAP@10 
F1@10 

Jina-V3 
FUC 
TR 
0.303 
0.137 
0.193 
0.291 
0.154 
0.191 

RFR 
0.289 
0.130 
0.185 
0.288 
0.150 
0.193 

SUC 
TR 
0.307 
0.143 
0.197 
0.292 
0.159 
0.187 

RFR 
0.295 
0.135 
0.194 
0.287 
0.152 
0.189 

FCC 
TR 
0.312 
0.144 
0.204 
0.295 
0.159 
0.190 

RFR 
0.317 
0.146 
0.206 
0.308 
0.166 
0.202 

SCC 
TR 
0.305 
0.136 
0.197 
0.296 
0.155 
0.198 

RFR 
0.317 
0.146 
0.209 
0.309 
0.166 
0.204 

Jina-V2 
FUC 
TR 
0.206 
0.084 
0.138 
0.202 
0.096 
0.137 

RFR 
0.256 
0.119 
0.166 
0.251 
0.133 
0.161 

SUC 
TR 
0.231 
0.100 
0.152 
0.223 
0.112 
0.149 

RFR 
0.274 
0.127 
0.179 
0.262 
0.140 
0.168 

FCC 
TR 
0.232 
0.098 
0.155 
0.219 
0.109 
0.143 

RFR 
0.288 
0.130 
0.182 
0.274 
0.144 
0.173 

SCC 
TR 
0.231 
0.099 
0.156 
0.220 
0.110 
0.148 

RFR 
0.297 
0.134 
0.191 
0.283 
0.148 
0.180 

BGE-M3 
FUC 
TR 
0.017 
0.006 
0.015 
0.018 
0.007 
0.014 

RFR 
0.032 
0.012 
0.018 
0.033 
0.012 
0.020 

SUC 
TR 
0.012 
0.003 
0.001 
0.012 
0.003 
0.011 

RFR 
0.029 
0.008 
0.017 
0.026 
0.009 
0.018 

FCC 
TR 
0.007 
0.001 
0.003 
0.012 
0.003 
0.012 

RFR 
0.040 
0.015 
0.026 
0.040 
0.016 
0.027 

SCC 
TR 
0.002 
0.001 
0.001 
0.006 
0.002 
0.007 

RFR 
0.034 
0.014 
0.021 
0.030 
0.015 
0.019 

Table 2: Comparative results on a subset of the NFCorpus dataset. 20% of the whole shuffled dataset was taken, deleting labels of documents not present in the subset dataset for retrieval evaluation. Scorings will be higher on the whole dataset. 

1 

CM : Chunking Methods (FUC: Fixed-Window Uncontextualized Chunks, SUC: Semantic Uncontextualized Chunks, FCC: Fixed-Window Contextualized Chunks, SCC: Semantic Contextualized Chunks).

2

[节选到此，后续正文见来源 URL]

## 6 Conclusion

While both approaches are effective solutions at mitigating the challenge of context-dilemma, maintaining context in document retrieval in certain scenarios, both cannot be considered definitive solutions to tackle the problem. Late chunking offers a more computationally efficient solution by leveraging the natural capabilities of embedding models. In contrast, contextual retrieval, with its reliance on LLMs for context augmentation and re-ranking, incurs higher computational expenses. It also notable that the type of document and it’s length can affect the performances, together with the LLM chosen for the task, smaller and more efficient models performing worse.
This distinction is crucial for applications where computational resources are a significant consideration like in real-world scenarios.

## Provenance

- Title: Reconstructing Context: Evaluating Advanced Chunking Strategies for Retrieval-Augmented Generation
- Authors: Carlo Merola; Jaspinder Singh
- Publication date: 2025-04-28
- arXiv: 2504.19754v1
- URL: https://arxiv.org/abs/2504.19754v1
- License evidence: https://arxiv.org/html/2504.19754v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
