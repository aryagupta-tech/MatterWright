"""MatterWright electronics engine.

common.py   process, environment and text-safety helpers with no design logic
gen/        IR -> KiCad project, routed board, fabrication files
verify/     independent checks; never imports from gen/ (tests enforce this)
sim/        ngspice checks built from IR values
"""
