"""Bounded declaration parser adapted from standalone Kube v3; no source values in output."""
import re

import yaml


def require(ok):
    if not ok:
        raise ValueError()


def check_path(path):
    parts = path.split("/")
    require(len(path) <= 200 and len(parts) <= 8 and path.endswith((".yaml", ".yml")))
    for part in parts:
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", part))
        require(part.lower() not in {"overlays", "patches", "kustomization.yaml",
                                      "kustomization.yml", "chart.yaml", "templates", "charts"})


def string(node):
    require(isinstance(node, yaml.ScalarNode) and
            node.tag == "tag:yaml.org,2002:str" and node.value.strip())
    return node.value


def fields(node, allowed=None):
    require(isinstance(node, yaml.MappingNode))
    result = {}
    for key, value in node.value:
        name = string(key)
        require(name not in result and (allowed is None or name in allowed))
        result[name] = value
    return result


def validate(node):
    if isinstance(node, yaml.MappingNode):
        for child in fields(node).values():
            validate(child)
    elif isinstance(node, yaml.SequenceNode):
        for child in node.value:
            validate(child)


def document(raw):
    require(0 < len(raw) <= 65536)
    source = raw.decode("utf-8")
    # PyYAML counts extra line separators that Git does not.
    require(not re.search(r"\r(?!\n)|[\x00\ufeff\x85\u2028\u2029]", source))
    require("{{" not in source)
    depth = 0
    for i, event in enumerate(yaml.parse(source, Loader=yaml.SafeLoader)):
        require(i < 4096 and not isinstance(event, yaml.AliasEvent))
        require(not getattr(event, "anchor", None) and not getattr(event, "tag", None))
        if isinstance(event, (yaml.MappingStartEvent, yaml.SequenceStartEvent)):
            depth += 1
            require(depth <= 24)
        elif isinstance(event, (yaml.MappingEndEvent, yaml.SequenceEndEvent)):
            depth -= 1
    node = yaml.compose(source, Loader=yaml.SafeLoader)
    validate(node)
    return fields(node, {"apiVersion", "kind", "metadata", "spec"})


def dns(value):
    require(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", value))
    return value


def label(value):
    require(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?", value))
    return value


def labels(node):
    items = fields(node)
    require(items)
    for key in items:
        prefix, slash, name = key.rpartition("/")
        if slash:
            require(len(prefix) <= 253)
            for component in prefix.split("."):
                dns(component)
        label(name)
    return {k: label(string(v)) for k, v in items.items()}


def metadata(node):
    meta = fields(node, {"name", "namespace", "labels", "annotations"})
    if "labels" in meta:
        labels(meta["labels"])
    if "annotations" in meta:
        for value in fields(meta["annotations"]).values():
            string(value)
    return meta


def parse(raw, path):
    check_path(path)
    doc = document(raw)
    meta = metadata(doc["metadata"])
    kind = string(doc["kind"])
    name = dns(string(meta["name"]))
    info = dict(path=path, kind=kind, name=name, namespace=dns(string(meta["namespace"])))
    lines = {"apiVersion": doc["apiVersion"], "kind": doc["kind"],
             "name": meta["name"], "namespace": meta["namespace"]}
    if kind == "Service":
        require(name[0].isalpha() and string(doc["apiVersion"]) == "v1")
        spec = fields(doc["spec"], {"ports", "selector", "clusterIP", "type"})
        if "type" in spec:
            require(string(spec["type"]) in {"ClusterIP", "NodePort", "LoadBalancer"})
        selected = labels(spec["selector"])
        lines["selector"] = spec["selector"]
    else:
        require(kind in {"Deployment", "StatefulSet"} and
                string(doc["apiVersion"]) == "apps/v1")
        spec = fields(doc["spec"], {"replicas", "selector", "template", "serviceName"})
        if kind == "StatefulSet":
            dns(string(spec["serviceName"]))
        else:
            require("serviceName" not in spec)
        match = fields(spec["selector"], {"matchLabels"})["matchLabels"]
        template = fields(spec["template"], {"metadata", "spec"})
        pod = metadata(template["metadata"])
        require("namespace" not in pod and "name" not in pod)
        containers = fields(template["spec"])["containers"]
        require(isinstance(containers, yaml.SequenceNode) and containers.value)
        for container in containers.value:
            dns(string(fields(container)["name"]))
        selected = labels(pod["labels"])
        require(labels(match).items() <= selected.items())
        lines.update(matchLabels=match, podLabels=pod["labels"])
    info["lines"] = {}
    for key, node in lines.items():
        first = node.start_mark.line + 1
        if isinstance(node, yaml.MappingNode):
            # Exclusive end at column zero is already on the following line.
            end = node.value[-1][1].end_mark
            info["lines"][key] = [first, end.line + int(end.column != 0)]
        else:
            require(node.start_mark.line == node.end_mark.line)
            info["lines"][key] = first
    return info, selected


def relations(records):
    services, pods = [], []
    seen = set()
    for info, values in records:
        key = info["namespace"], info["kind"], info["name"]
        require(key not in seen)
        seen.add(key)
        (services if info["kind"] == "Service" else pods).append((info, values))
    require(services and pods)
    edges = []
    for svc, selector in services:
        matches = [pod for pod, values in pods if svc["namespace"] == pod["namespace"]
                   and selector.items() <= values.items()]
        require(len(matches) == 1)
        edges.append(dict(service=svc, workload=matches[0]))
    return edges
