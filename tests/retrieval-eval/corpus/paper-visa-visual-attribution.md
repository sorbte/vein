## Abstract

Generation with source attribution is important for enhancing the verifiability of retrieval-augmented generation (RAG) systems. However, existing approaches in RAG primarily link generated content to document-level references, making it challenging for users to locate evidence among multiple content-rich retrieved documents. To address this challenge, we propose Retrieval-Augmented Generation with Visual Source Attribution (VISA), a novel approach that combines answer generation with visual source attribution. Leveraging large vision-language models (VLMs), VISA identifies the evidence and highlights the exact regions that support the generated answers with bounding boxes in the retrieved document screenshots. To evaluate its effectiveness, we curated two datasets: Wiki-VISA, based on crawled Wikipedia webpage screenshots, and Paper-VISA, derived from PubLayNet and tailored to the medical domain. Experimental results demonstrate the effectiveness of VISA for visual source attribution on documents' original look, as well as highlighting the challenges for improvement. Code, data, and model checkpoints will be released.

## 3 Method

3.1 Task Definition

Our VISA is a novel source attribution method primarily designed for vision-based RAG systems.
To formally define the task of RAG with visual-based source attribution: given a textual user query as the RAG system input, the retrieval component of the system needs to retrieve a set of candidate documents from corpus .
Then the generation component of the system needs to return three outputs: an answer that answers the query , the identifier of the most relevant document in , and a bounding box coordinates within that highlight the content supporting the generated answer .

In a vision-based RAG setup, user queries are textual, while all documents in the corpus are screenshots of documents (e.g., webpages or PDF pages) provided as image inputs.

3.2 Generation with Visual Source Attribution

This paper focuses on VISA within the generation component of vision-based RAG systems. As discussed in the previous section, VISA must handle multimodal input. To achieve this, we leverage VLMs for implementing VISA. Specifically, for a given query and a set of retrieved candidate documents (i.e., screenshots of documents), the system processes the inputs as follows: query tokens are directly input into the language model, while document screenshots are first processed by the image encoder to extract image representations, which are then fed into the language model.

The language model subsequently generates the answer, the identifier of the relevant document, and the xy-coordinates of the bounding box’s top-left and bottom-right corner on the content that supports the generated answer.
Notably, this entire process can be framed as a next-token prediction task.
Finally, the generated identifier and bounding box coordinates are used to draw the bounding box on the target document screenshot, which is presented to the user along with the generated answer.

Technically, existing instruction-tuned VLMs, such as Qwen2-VL-72B Wang et al. (2024) , can potentially be prompted to perform VISA in a zero-shot manner.
However, we find that VISA remains a challenging task.
Consequently, further supervised fine-tuning on a dedicated VISA task dataset is necessary.
In the next section, we introduce the datasets we crafted specifically for training and evaluating VISA.

3.3 Dataset Acquisition

The training and evaluation data suitable for the VISA task needs to be formatted as follows:
the input consists of a textual query and document screenshot images as multimodal inputs,
while the target outputs include the textual short answer, the relevant document identifier, and the coordinates of the bounding box.
To create datasets that meet these requirements, we craft existing publicly available datasets to support the training and evaluation of our proposed VISA method.

Wiki-VISA is derived from the Natural Questions (NQ) dataset Kwiatkowski et al. (2019) .
The original NQ dataset provides natural questions, along with short and long answers sourced from Wikipedia webpages.
We use the short answers as answer targets.
However, the original dataset does not contain the original webpage screenshots.
We use the Selenium Python toolkit 1 1 
1

[节选到此，后续正文见来源 URL]

## 4 Experiment Setup

4.1 Evaluation

Evaluation metrics assessed both the generated answers and bounding box predictions.
Relaxed exact match (EM) was used to measure generated answer accuracy, considering a generated answer correct if it shares a subsequence relationship with the golden answer and differs by no more than 20 characters.
For bounding boxes, Intersection over Union (IoU) was calculated to determine localization precision, with an IoU threshold of 0.5 indicating a correct prediction.

To analyze performance across varying content types, test samples were categorized by the modality and location of the evidence.
For Wiki-VISA, categories included first-page passages, passages beyond the first page, and non-passage content such as tables and figures.
For Paper-VISA, since it is a single-page document, categories were divided into passage and non-passage content.
The overall accuracy for each dataset was computed as a macro average across these categories.

We evaluate the effectiveness of VISA in two different settings: Single oracle candidate and Multi-candidate .
Single oracle candidate setting solely evaluates the generation and visual attribution component.
We conduct controlled experiments by training and testing the VLMs using only a single ground truth relevant document screenshot as input.
In this setup, it is guaranteed that the answer can be found within the input document.
The VLMs do not need to predict the relevant document identifier and can focus exclusively on answer generation and bounding box prediction.

In a Multi-candidate setting, the model is evaluated on its ability to distinguish relevant documents from irrelevant ones, in addition to generating accurate answers and bounding boxes.
This setup better reflects the RAG scenarios in which multiple candidate documents are retrieved, and the model must not only generate a correct response but also attribute it to the correct source document.
For the Multi-candidate evaluation, we assess two configurations:
Multi-candidate, Oracle in Candidates which has ground truth in candidates, this setting has the same query set as the single setting, hence directly comparable.
Multi-candidate, Full contains the additional 20% cases where ground truth has no answer.

4.2 Training Details

To train vision-language models (VLMs) for answer generation with VISA, we initialized the models using the open-source Qwen2-VL-2B and Qwen2-VL-7B Wang et al. (2024) , finetuning on the training datasets described in Section 3.3 .

[节选到此，后续正文见来源 URL]

## 6 Analysis

6.1 Out-of-Domain Zero-Shot

Table 3 shows the effectiveness of VISA while trained with different data combinations in the single candidate setting.
It enables us to study the effectiveness of out-of-domain transfer and augmentation.
First, we highlight the challenges of zero-shot generalization in VISA.
Training and evaluating on in-domain achieves an effective bounding box accuracy, e.g. 54.2% on average for Wiki-VISA.
However, significant performance drops are observed when models are tested on out-of-domain datasets.
For instance, a model trained on Wiki-VISA achieves only 27.8% bounding box accuracy on Paper-VISA, while a model trained on Paper-VISA achieves near-zero performance (0.2%) on Wiki-VISA.
This gap underscores the difficulty of transferring visual source attribution capabilities across datasets with differing document structures, layouts, and content modalities.
Interestingly, Wiki-VISA appears to transfer better to Paper-VISA compared to the reverse.
This may be because of the multi-page nature of Wiki-VISA, which provides richer training signals that generalize better to simpler single-page setting in Paper-VISA.

FineWeb-VISA shows as a promising resource for training models with improved zero-shot capabilities. When trained on FineWeb-VISA alone, the model achieves 37.6% bounding box accuracy on Wiki-VISA and 22.0% on Paper-VISA.
Notably, FineWeb-VISA outperforms Wiki-VISA training on [>1] passage bbx accuracy for Wiki-VISA (57.3% vs. 50.1%), suggesting its effectiveness in handling long and complex document structures.
However, FineWeb-VISA does not perform as well on non-passage content, likely due to its training focus on passage-level targets.

Figure 2: Type of errors in the evaluation of Wiki-VISA. 

6.2 Data Augmentation

[节选到此，后续正文见来源 URL]

## 7 Conclusion

In this paper, we introduced VISA, a visual source attribution approach for retrieval-augmented generation pipeline.
By leveraging vision-language models, VISA not only generates answers to user queries but also provides bounding boxes that visually attribute the supporting evidence within document screenshots.
This capability enhances transparency and supports users in verifying the generated information effectively.
Through the development of curated datasets, we demonstrated the effectiveness of VISA across diverse document types and layouts, including complex multi-page documents and multimodal content.
Our experimental results highlight the potential of VISA to bridge the gap between information retrieval and answer generation by offering finer-grained, visually grounded evidence attribution.
Moving forward, we hope VISA represents a pioneering step for more verifiable and user-friendly RAG systems.

## 8 Limitations

While VISA demonstrates promising results for answer generation and content grounding in vision-based RAG systems, it has several limitations.
First, it focuses on generating short answers, which may not suffice for scenarios requiring detailed or explanatory responses, highlighting the need for enhancements in generating richer context.
Second, it assumes answers are derived from a single, localized region within a document, which limits its effectiveness for cases where evidence spans multiple sections or modalities (e.g., combining text and tables).
Third, while our evaluation spans web and medical scientific papers with various content modalities (e.g., passages, tables, figures), it does not fully capture the diversity of real-world documents such as scanned or handwritten content.
Additionally, as VISA aims to make it intuitive for users to verify answers, conducting user studies could further confirm its practical utility.

## Provenance

- Title: VISA: Retrieval Augmented Generation with Visual Source Attribution
- Authors: Xueguang Ma; Shengyao Zhuang; Bevan Koopman; Guido Zuccon; Wenhu Chen; Jimmy Lin
- Publication date: 2024-12-19
- arXiv: 2412.14457v1
- URL: https://arxiv.org/abs/2412.14457v1
- License evidence: https://arxiv.org/html/2412.14457v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
