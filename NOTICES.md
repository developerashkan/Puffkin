# Third-party models

The MIT license in `LICENSE` covers Puffkin's own code. The model files under
`public/models/` are third-party work, redistributed unchanged, and stay under their
own licenses:

| Files | Source | License |
| :-- | :-- | :-- |
| `hand_landmarker.task`, `face_landmarker.task`, `blaze_face_short_range.tflite`, `selfie_segmenter.tflite`, `magic_touch.tflite`, `efficientnet_lite0.tflite` | Google MediaPipe | Apache-2.0 |
| `depth-anything-v2-small/` | Depth Anything V2 Small (ONNX export) | Apache-2.0 |
| `mobileclip_s0/` | Apple MobileCLIP-S0 (ONNX export) | Apple ML Research Model license: research use |

Speech models (Whisper, Piper voices) are downloaded at run time and are not part of
this repository.
