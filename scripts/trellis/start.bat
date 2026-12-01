@echo off
rem 설치된 TRELLIS.2(Windows 8GB 포팅 설치본)를 이 PC 안에서만 켭니다. 설치 폴더는 고치지 않습니다.
rem TRELLIS_ROOT 환경 변수로 설치 폴더를 바꿀 수 있습니다(기본 D:\TRELLIS2-stableprojectorz).
if not defined TRELLIS_ROOT set "TRELLIS_ROOT=D:\TRELLIS2-stableprojectorz"
set "TOOLS=%TRELLIS_ROOT%\tools"
set "CODE=%TRELLIS_ROOT%\code"
set "PY=%TOOLS%\python\python.exe"
set "HF_HOME=%CODE%\models"
set "VIRTUAL_ENV=%CODE%\venv"
set SETUPTOOLS_USE_DISTUTILS=
set OPENCV_IO_ENABLE_OPENEXR=1
set ATTN_BACKEND=xformers
set PYTORCH_CUDA_ALLOC_CONF=max_split_size_mb:128,expandable_segments:True
set PYTHONNOUSERSITE=1
set PYTHONPATH=
set CONDA_PREFIX=
set CONDA_DEFAULT_ENV=
set HF_HUB_OFFLINE=1
set TRANSFORMERS_OFFLINE=1
set HF_DATASETS_OFFLINE=1
set "PATH=%TOOLS%\python;%TOOLS%\python\Scripts;%TOOLS%\git\mingw64\bin;%TOOLS%\git\cmd;%TOOLS%\git\usr\bin;%SystemRoot%\system32"
cd /d "%CODE%"
"%PY%" app.py --host 127.0.0.1 --port 8080
