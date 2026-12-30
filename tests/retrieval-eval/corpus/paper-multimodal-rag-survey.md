## Abstract

Multimodal Retrieval-Augmented Generation (MRAG) enhances large language models (LLMs) by integrating multimodal data (text, images, videos) into retrieval and generation processes, overcoming the limitations of text-only Retrieval-Augmented Generation (RAG). While RAG improves response accuracy by incorporating external textual knowledge, MRAG extends this framework to include multimodal retrieval and generation, leveraging contextual information from diverse data types. This approach reduces hallucinations and enhances question-answering systems by grounding responses in factual, multimodal knowledge. Recent studies show MRAG outperforms traditional RAG, especially in scenarios requiring both visual and textual understanding. This survey reviews MRAG's essential components, datasets, evaluation methods, and limitations, providing insights into its construction and improvement. It also identifies challenges and future research directions, highlighting MRAG's potential to revolutionize multimodal information retrieval and generation. By offering a comprehensive perspective, this work encourages further exploration into this promising paradigm.

## 2. Overview of MRAG

Multimodal Retrieval-Augmented Generation ( MRAG ) represents a significant evolution of the traditional Retrieval-Augmented Generation ( RAG ) framework, building upon its foundational structure while extending its capabilities to process diverse data modalities. While RAG is limited to processing plain text, MRAG integrates multimodal data, including images, audio, video, and text, enabling it to address more complex and diverse real-world applications where information spans multiple modalities.

In the early stages of MRAG development, researchers converted multimodal data into unified textual representations. This approach allowed for a seamless transition from RAG to MRAG by leveraging existing text-based retrieval and generation mechanisms. Although this strategy simplified multimodal data integration and improved the end-to-end user experience, it introduced significant limitations. For instance, the conversion process often resulted in the loss of modality-specific information, such as visual details in images or tonal nuances in audio, restricting the system’s ability to fully exploit the potential of multimodal inputs. Subsequent research has focused on addressing these limitations by developing more advanced methods to optimize MRAG systems. These advancements have substantially enhanced MRAG’s performance and versatility, achieving state-of-the-art results across various multimodal tasks. This paper categorizes the evolution of MRAG into three distinct stages:

2.1. MRAG1.0

The initial stage of the MRAG framework, commonly termed "pseudo-MRAG", emerged as a straightforward extension of the highly successful RAG paradigm. This stage was rapidly adopted due to its adherence to RAG’s core principles, with modifications to support multimodal data. As illustrated in Figure 1 , the MRAG1.0 architecture consists of three key components: Document Parsing and Indexing, Retrieval, and Generation.

•

[节选到此，后续正文见来源 URL]

## 3. Components & Technologies of MRAG

In this section, we will sequentially introduce the details of the five key technical components of MRAG:
Multimodal Document Parsing and Indexing (section 3.1 ), Multimodal Search Planning (section 3.2 ),
Multimodal Retrieval (section 3.3 ),
Multimodal Generation (section 3.4 )

3.1. Multimodal Document Parsing and Indexing

MRAG systems significantly enhance the reliability and quality of generated answers, by integrating target multimodal knowledge from external multimodal knowledge bases.
Target multimodal knowledge can be derived from various granularity in knowledge bases, including localized segments within a single document, cross-segment references within a document, or even cross-document knowledge collections.
Thus, how to effectively parse, index, and organize the multimodal documents in external knowledge bases, can largely affect the model’s utilization of target multimodal knowledge, thereby determining end-to-end performance.
In this section, we first classify documents in multimodal knowledge bases according to their structure, then we provide a detailed introduction to the parsing methods and the evolution of these methods for different types of multimodal documents. Specifically, multimodal documents can be categorized into the following three types:

• 

Unstructured Multimodal Data: refers to various multimodal information that does not have a specific format or schema, such as text, images, videos, and audio.
Among the unstructured data, documents with images are widely studied in MRAG. For example, SlideVQA ( Tanaka et al., 2023 ) is a typical dataset for visual question-answering task, where all documents are input as images.

• 

Semi-structured Multimodal Data: mainly refers to multimodal information that lacks the rigid schema of traditional relational databases but retains some organizational features, such as PDFs, HTML, XML, and JSON.
In such documents, rule-based methods can directly extract structural characteristics. For instance, in HTML, the title can be identified using the <title> tag.
A common challenge in processing these documents is that their inherent structure, easily interpretable by humans, is often lost during parsing, resulting in information loss.

• 

Structured Multimodal Data: refers to multimodal information arranged in a predefined format, typically following a fixed schema, such as relational databases and knowledge graphs.
The primary challenge in handling such data is formulating an accurate structured query language corresponding to natural language.

[节选到此，后续正文见来源 URL]

## 5. Evaluation Metrics of MRAG

Multimodal RAG systems generally consist of four core components: document parsing, search planning, retrieval, and generation, which collectively influence their end-to-end performance. Accurate and comprehensive evaluation of these components is essential, leveraging available multimodal benchmarks. In practice, three common evaluation strategies are typically employed: human evaluation, rule-based evaluation, and LLM/MLLM-based evaluation. Each strategy offers distinct advantages and disadvantages in calculating evaluation metrics.

• 

Human evaluation : Human evaluation is widely regarded as the gold standard for assessing MRAG systems, as their effectiveness is ultimately determined by human users. This method is extensively used in research to ensure the reliability and relevance of model outputs. For instance, Bingo ( Cui et al., 2023 ) employs human annotators to assess the accuracy of GPT-4V’s responses, with a focus on identifying and analyzing model biases. In hallucination detection, M-HalDetect ( Gunjal et al., 2024 ) demonstrates that human evaluation outperforms model-based methods in detecting subtle inaccuracies, highlighting its precision. Additionally, WV-Arena ( Lu et al., 2024a ) uses a human voting system combined with Elo ratings to rank and compare multiple models, providing a robust benchmarking framework.
However, human evaluation presents challenges, including increased time and labor costs, which limit its scalability for large-scale assessments. The reliability of results can also be affected by the limited number of evaluators, as individual biases may influence outcomes. To address these issues, some studies employ diverse evaluator pools and cross-validation techniques to enhance the balance and representativeness of assessments. Nonetheless, the trade-off between evaluation accuracy and resource expenditure remains a critical consideration in designing RAG model evaluation methodologies.

•

[节选到此，后续正文见来源 URL]

## 6. Challenges of MRAG

In this section, we delineate the challenges associated with various modules in a MRAG system. These challenges span multiple critical components, including document parsing and indexing, search planning, retrieval, generation, dataset, and evaluation. Each module presents unique complexities that must be addressed to ensure the system’s effectiveness and robustness.

6.1. Document Parsing and Indexing

Document parsing and indexing has established the data foundation based on MRAG, which plays a crucial role in the entire system. The relevant technologies extensively studied even before the advent of LLMs, have seen significant advancements in the LLM era. However, they continue to face several challenges that necessitate further exploration and refinement.

• 

Challenges in Data Accuracy and Completeness: As the primary input source, the accuracy and completeness of upstream data are critical. Errors or omissions in the upstream data can propagate and amplify downstream, significantly degrading system performance. For example, while MRAG systems have enhanced document information preservation—such as capturing per-page screenshots—they still face challenges in maintaining inter-page relationships. This limitation is particularly problematic in long documents with associated segments. Preserving these relationships is essential for ensuring contextually accurate outputs.

•

[节选到此，后续正文见来源 URL]

## 7. Future Directions

In this chapter, we propose several suggestions to the future development of multimodal Retrieval-Augmented Generation (MRAG) systems, informed by related research and identified challenges. These recommendations collectively aim to overcome existing limitations and unlock the full potential of MRAG in complex, real-world scenarios.

7.1. Documents Parsing

Multimodal document parsing has become a crucial element in MRAG systems, particularly with the emergence of large language models (LLMs) and multimodal large models (MLLMs). The fusion of text, images, and other data types into a cohesive framework presents both transformative opportunities and notable challenges. This paper provides a detailed analysis of future directions in this evolving field.

• 

Enhancing Data Accuracy and Completeness: 

– 

Contextual Relationship Preservation: To improve the accuracy and coherence of multimodal document parsing, especially for long and complex documents, advanced algorithms are needed to capture and preserve both inter-page and intra-document relationships. Techniques such as graph-based representations and hierarchical document modeling can help maintain contextual coherence across the document. These methods enable the system to understand structural and semantic dependencies between sections, tables, figures, and other elements, ensuring the preservation of the document’s logical flow.
Additionally, cross-referencing mechanisms are essential for linking related content across pages. These mechanisms dynamically connect sections, tables, and figures, facilitating seamless retrieval and utilization of contextual relationships in downstream tasks like information extraction, summarization, or question answering. By integrating these approaches, the system can better handle the complexities of long documents, ensuring accurate maintenance and leveraging of contextual relationships for enhanced performance in multimodal document understanding tasks. This is particularly

[节选到此，后续正文见来源 URL]

## Provenance

- Title: A Survey of Multimodal Retrieval-Augmented Generation
- Authors: Lang Mei; Siyu Mo; Zhihan Yang; Chong Chen
- Publication date: 2025-03-26
- arXiv: 2504.08748v1
- URL: https://arxiv.org/abs/2504.08748v1
- License evidence: https://arxiv.org/html/2504.08748v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
